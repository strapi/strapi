import ciInfo from 'ci-info';

/*
 * Keep these rules the same as `resolvePromptMode` and `AGENT_SESSION_MARKERS` in create-strapi-app
 * (packages/cli/create-strapi-app/src/utils/invocation.ts), so both CLIs decide in the same way
 * whether they can ask questions.
 */

export type NonInteractiveReason = 'flag' | 'agent' | 'ci' | 'no-tty';

type InteractiveMode = { interactive: true };
type NonInteractiveMode = { interactive: false; reason: NonInteractiveReason };

export type PromptMode = InteractiveMode | NonInteractiveMode;

export const NON_INTERACTIVE_REASONS: Record<NonInteractiveReason, string> = {
  flag: 'You used --non-interactive',
  agent: 'A coding agent is running the CLI',
  ci: 'A CI environment was detected',
  'no-tty': 'The input or the output is not a terminal',
};

/**
 * Environment markers that a coding agent sets in the shells where it runs commands. A person's
 * terminal does not set them, so weak markers such as `CURSOR_TRACE_ID` (every Cursor integrated
 * terminal) are left out.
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

/**
 * `true` when a coding agent runs the commands, so nobody can answer the prompts: the explicit
 * opt-in `STRAPI_AGENT`, or a marker from `AGENT_SESSION_MARKERS`. An empty value does not count.
 */
export const detectAgentSession = (env: NodeJS.ProcessEnv = process.env) => {
  if ((env.STRAPI_AGENT?.trim() ?? '') !== '') {
    return true;
  }

  return AGENT_SESSION_MARKERS.some(([name, matches]) => {
    const value = env[name]?.trim() ?? '';

    return value !== '' && (matches?.(value) ?? true);
  });
};

/**
 * Tells whether the CLI can ask questions. Signals, strongest first:
 * 1. `--non-interactive`: never ask.
 * 2. `--interactive`: do not switch off the prompts for an agent, in CI or without a terminal.
 * 3. A coding agent session: some agents run commands in a pseudo-terminal without CI set, so the
 *    terminal check alone lets the prompts block them.
 * 4. CI: nobody answers, even with a terminal.
 * 5. No terminal on stdin or stdout: the prompts cannot read answers or cannot be seen.
 */
export function resolvePromptMode({
  nonInteractive,
  interactive,
  agentSession = detectAgentSession(),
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

  if (agentSession) {
    return { interactive: false, reason: 'agent' };
  }

  if (ciInfo.isCI) {
    return { interactive: false, reason: 'ci' };
  }

  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    return { interactive: false, reason: 'no-tty' };
  }

  return { interactive: true };
}
