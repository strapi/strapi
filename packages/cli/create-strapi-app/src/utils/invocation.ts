import { determineAgent, KNOWN_AGENTS } from '@vercel/detect-agent';
import ciInfo from 'ci-info';

export type Invocation = 'agent' | 'ci' | 'human' | 'unknown';

export interface InvocationInfo {
  invocation: Invocation;
  /** Name from a fixed list, `other` for an unlisted agent, `null` when no agent is involved. */
  agentName: string | null;
  /**
   * `true` when a coding agent runs the commands, so nobody can answer the prompts: an explicit
   * opt-in (`--agent`, `STRAPI_AGENT`) or a marker from `AGENT_SESSION_MARKERS`. Weak markers that
   * only label telemetry leave it `false`.
   */
  agentSession: boolean;
}

const KNOWN_AGENT_NAMES = new Set<string>(Object.values(KNOWN_AGENTS));

// Never send free text from the environment: map every value to a fixed list so the property stays
// low-cardinality and cannot carry anything the user typed.
// `AI_AGENT` can carry a version or a suffix (Claude Code sets `claude-code_2-1-301_agent`), so only
// the first segment is read.
const normalizeAgentName = (raw: string) => {
  const [name = ''] = raw
    .trim()
    .toLowerCase()
    .split(/[_/@:\s]/);

  if (name === 'claude' || name === 'claude-code') {
    return 'claude-code';
  }

  return KNOWN_AGENT_NAMES.has(name) ? name : 'other';
};

const getExplicitAgent = (agentFlag?: string) => {
  // `--agent` wins over `STRAPI_AGENT`. An empty or whitespace value does not count as an opt-in.
  const value = agentFlag?.trim() || process.env.STRAPI_AGENT?.trim() || '';

  return value === '' ? null : normalizeAgentName(value);
};

const getDetectedAgent = async () => {
  try {
    const result = await determineAgent();

    return result.isAgent ? normalizeAgentName(result.agent?.name ?? '') : null;
  } catch {
    return null;
  }
};

/**
 * Environment markers that a coding agent sets in the shells where it runs commands. A person's
 * terminal does not set them. `@vercel/detect-agent` also reads weak markers, which this list
 * leaves out on purpose: `CURSOR_TRACE_ID` (every Cursor integrated terminal), `REPL_ID` (every
 * Replit shell), the `COPILOT_*` settings a person can export, and the `/opt/.devin` file. Those
 * still label telemetry, but they do not switch off the prompts.
 *
 * Keep this list and the `STRAPI_AGENT` opt-in the same as in @strapi/strapi
 * (packages/core/strapi/src/cli/utils/prompt-mode.ts).
 */
export const AGENT_SESSION_MARKERS: ReadonlyArray<
  readonly [name: string, matches?: (v: string) => boolean]
> = [
  ['AI_AGENT'],
  ['CURSOR_AGENT'],
  ['CURSOR_EXTENSION_HOST_ROLE', (v) => v === 'agent-exec'],
  ['GEMINI_CLI'],
  ['CODEX_SANDBOX'],
  ['CODEX_CI'],
  ['CODEX_THREAD_ID'],
  ['ANTIGRAVITY_AGENT'],
  ['AUGMENT_AGENT'],
  ['OPENCODE', (v) => v === '1'],
  ['OPENCODE_CLIENT'],
  ['CLAUDECODE'],
  ['CLAUDE_CODE'],
];

const hasAgentSessionMarker = () =>
  AGENT_SESSION_MARKERS.some(([name, matches]) => {
    const value = process.env[name]?.trim() ?? '';

    return value !== '' && (matches?.(value) ?? true);
  });

/** Shared CI and terminal facts for telemetry and prompt mode. */
const readEnvironment = () => ({
  isCI: ciInfo.isCI,
  hasTerminal: process.stdin.isTTY === true && process.stdout.isTTY === true,
});

/**
 * Tells how create-strapi-app was started. Signals, strongest first:
 * 1. `--agent <name>` or `STRAPI_AGENT`: the caller says it is an agent.
 * 2. Environment markers that coding agents set (via `@vercel/detect-agent`).
 * 3. CI (via `ci-info`), so CI runs are not counted as agents.
 * 4. A terminal on stdin and stdout means `human`. Anything else is `unknown`, because a missing
 *    terminal alone does not prove an agent.
 *
 * `agentSession` is stricter than `invocation === 'agent'`: see `AGENT_SESSION_MARKERS`.
 */
export async function detectInvocation({
  agentFlag,
}: { agentFlag?: string } = {}): Promise<InvocationInfo> {
  const explicitAgent = getExplicitAgent(agentFlag);
  const agentSession = explicitAgent !== null || hasAgentSessionMarker();
  // A strong marker means a coding agent runs the commands, even if the detector names none.
  const agentName = explicitAgent ?? (await getDetectedAgent()) ?? (agentSession ? 'other' : null);

  if (agentName !== null) {
    return { invocation: 'agent', agentName, agentSession };
  }

  const { isCI, hasTerminal } = readEnvironment();

  if (isCI) {
    return { invocation: 'ci', agentName: null, agentSession };
  }

  return { invocation: hasTerminal ? 'human' : 'unknown', agentName: null, agentSession };
}

/*
 * Keep these rules the same as `resolvePromptMode` in @strapi/strapi
 * (packages/core/strapi/src/cli/utils/prompt-mode.ts), so both CLIs decide in the same way
 * whether they can ask questions.
 */
export type NonInteractiveReason = 'flag' | 'agent' | 'ci' | 'no-tty';

type InteractiveMode = { interactive: true };
type NonInteractiveMode = { interactive: false; reason: NonInteractiveReason };

export type PromptMode = InteractiveMode | NonInteractiveMode;

/**
 * Tells whether the CLI can ask questions. Signals, strongest first:
 * 1. `--non-interactive`: never ask.
 * 2. `--interactive`: do not switch off the prompts for an agent, in CI or without a terminal.
 *    `--quickstart` still skips the prompts. Each prompt opens its own readline, so the first prompt
 *    reads all of a piped stdin: answers must arrive one at a time, after each prompt shows.
 * 3. A coding agent session (`agentSession` from `detectInvocation()`): some agents run commands
 *    in a pseudo-terminal without CI set, so the terminal check alone lets the prompts block them.
 *    Weak markers such as `CURSOR_TRACE_ID` do not count, because a person's terminal sets them.
 * 4. CI: nobody answers, even with a terminal.
 * 5. No terminal on stdin or stdout: the prompts cannot read answers or cannot be seen.
 */
export function resolvePromptMode({
  nonInteractive,
  interactive,
  agentSession,
}: {
  nonInteractive?: boolean;
  interactive?: boolean;
  agentSession?: boolean;
}): PromptMode {
  if (nonInteractive === true) {
    return { interactive: false, reason: 'flag' };
  }

  if (interactive === true) {
    return { interactive: true };
  }

  if (agentSession === true) {
    return { interactive: false, reason: 'agent' };
  }

  const { isCI, hasTerminal } = readEnvironment();

  if (isCI) {
    return { interactive: false, reason: 'ci' };
  }

  if (!hasTerminal) {
    return { interactive: false, reason: 'no-tty' };
  }

  return { interactive: true };
}
