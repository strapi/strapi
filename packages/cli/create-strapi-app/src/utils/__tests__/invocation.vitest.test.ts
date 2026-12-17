import { determineAgent } from '@vercel/detect-agent';
import ciInfo from 'ci-info';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { AGENT_SESSION_MARKERS, detectInvocation, resolvePromptMode } from '../invocation';
import { isTelemetryDisabled } from '../usage';

vi.mock('@vercel/detect-agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@vercel/detect-agent')>()),
  determineAgent: vi.fn(),
}));
vi.mock('ci-info', () => ({ default: { isCI: false } }));

const mockedDetermineAgent = determineAgent as unknown as Mock;
const mockedCiInfo = ciInfo as { isCI: boolean };

/** Removes the agent markers of the shell that runs the tests, such as `CLAUDECODE`. */
const clearAgentEnv = () => {
  delete process.env.STRAPI_AGENT;
  AGENT_SESSION_MARKERS.forEach(([name]) => delete process.env[name]);
};

const setTty = (stream: NodeJS.ReadStream | NodeJS.WriteStream, value: boolean | undefined) => {
  Object.defineProperty(stream, 'isTTY', { value, configurable: true });
};

describe('detectInvocation', () => {
  const originalEnv = process.env;
  const originalStdinTty = process.stdin.isTTY;
  const originalStdoutTty = process.stdout.isTTY;

  beforeEach(() => {
    process.env = { ...originalEnv };
    clearAgentEnv();
    mockedDetermineAgent.mockReset();
    mockedDetermineAgent.mockResolvedValue({ isAgent: false, agent: undefined });
    mockedCiInfo.isCI = false;
    setTty(process.stdin, true);
    setTty(process.stdout, true);
  });

  afterEach(() => {
    process.env = originalEnv;
    setTty(process.stdin, originalStdinTty);
    setTty(process.stdout, originalStdoutTty);
  });

  it('returns human when there is a terminal and no other signal', async () => {
    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'human',
      agentName: null,
      agentSession: false,
    });
  });

  it('returns unknown when there is no terminal and no other signal', async () => {
    setTty(process.stdout, undefined);

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'unknown',
      agentName: null,
      agentSession: false,
    });
  });

  it('returns agent with the detected name', async () => {
    mockedDetermineAgent.mockResolvedValue({ isAgent: true, agent: { name: 'cursor' } });

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'agent',
      agentName: 'cursor',
      agentSession: false,
    });
  });

  it('renames claude to claude-code', async () => {
    mockedDetermineAgent.mockResolvedValue({ isAgent: true, agent: { name: 'claude' } });

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'agent',
      agentName: 'claude-code',
      agentSession: false,
    });
  });

  it.each(['claude-code_2-1-301_agent', 'claude-code/2.1.301', 'Claude-Code@2'])(
    'ignores the version in the AI_AGENT value %s',
    async (name) => {
      mockedDetermineAgent.mockResolvedValue({ isAgent: true, agent: { name } });

      await expect(detectInvocation()).resolves.toEqual({
        invocation: 'agent',
        agentName: 'claude-code',
        agentSession: false,
      });
    }
  );

  it('never sends an agent name that is not in the fixed list', async () => {
    mockedDetermineAgent.mockResolvedValue({ isAgent: true, agent: { name: 'my-private-bot' } });

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'agent',
      agentName: 'other',
      agentSession: false,
    });
  });

  it('returns ci when CI is detected and no agent is', async () => {
    mockedCiInfo.isCI = true;

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'ci',
      agentName: null,
      agentSession: false,
    });
  });

  it('returns agent when both an agent and CI are detected', async () => {
    mockedCiInfo.isCI = true;
    mockedDetermineAgent.mockResolvedValue({ isAgent: true, agent: { name: 'codex' } });

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'agent',
      agentName: 'codex',
      agentSession: false,
    });
  });

  it('reads STRAPI_AGENT as an explicit opt-in', async () => {
    process.env.STRAPI_AGENT = 'Gemini';

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'agent',
      agentName: 'gemini',
      agentSession: true,
    });
    expect(mockedDetermineAgent).not.toHaveBeenCalled();
  });

  it('lets the --agent flag win over STRAPI_AGENT', async () => {
    process.env.STRAPI_AGENT = 'gemini';

    await expect(detectInvocation({ agentFlag: 'codex' })).resolves.toEqual({
      invocation: 'agent',
      agentName: 'codex',
      agentSession: true,
    });
  });

  it('maps a bare STRAPI_AGENT=1 to other', async () => {
    process.env.STRAPI_AGENT = '1';

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'agent',
      agentName: 'other',
      agentSession: true,
    });
  });

  it('ignores an empty STRAPI_AGENT', async () => {
    process.env.STRAPI_AGENT = '  ';

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'human',
      agentName: null,
      agentSession: false,
    });
  });

  it('falls back to the other signals when agent detection throws', async () => {
    mockedDetermineAgent.mockRejectedValue(new Error('boom'));

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'human',
      agentName: null,
      agentSession: false,
    });
  });

  it('reports an agent when a strong marker is set and agent detection throws', async () => {
    process.env.CLAUDECODE = '1';
    mockedDetermineAgent.mockRejectedValue(new Error('boom'));

    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'agent',
      agentName: 'other',
      agentSession: true,
    });
  });
});

describe('isTelemetryDisabled', () => {
  const originalValue = process.env.STRAPI_TELEMETRY_DISABLED;

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env.STRAPI_TELEMETRY_DISABLED;
    } else {
      process.env.STRAPI_TELEMETRY_DISABLED = originalValue;
    }
  });

  it.each(['1', 'true', 'TRUE'])('is true for %s', (value) => {
    process.env.STRAPI_TELEMETRY_DISABLED = value;

    expect(isTelemetryDisabled()).toBe(true);
  });

  it.each(['', '0', 'false', 'no'])('is false for "%s"', (value) => {
    process.env.STRAPI_TELEMETRY_DISABLED = value;

    expect(isTelemetryDisabled()).toBe(false);
  });

  it('is false when the variable is not set', () => {
    delete process.env.STRAPI_TELEMETRY_DISABLED;

    expect(isTelemetryDisabled()).toBe(false);
  });
});

describe('resolvePromptMode', () => {
  const originalEnv = process.env;
  const originalStdinTty = process.stdin.isTTY;
  const originalStdoutTty = process.stdout.isTTY;

  beforeEach(() => {
    process.env = { ...originalEnv };
    clearAgentEnv();
    mockedDetermineAgent.mockReset();
    mockedDetermineAgent.mockResolvedValue({ isAgent: false, agent: undefined });
    mockedCiInfo.isCI = false;
    setTty(process.stdin, true);
    setTty(process.stdout, true);
  });

  afterEach(() => {
    process.env = originalEnv;
    setTty(process.stdin, originalStdinTty);
    setTty(process.stdout, originalStdoutTty);
  });

  it('is interactive with a terminal and no CI', () => {
    expect(resolvePromptMode({})).toEqual({ interactive: true });
  });

  it('is not interactive when stdin is not a terminal', () => {
    setTty(process.stdin, undefined);

    expect(resolvePromptMode({})).toEqual({ interactive: false, reason: 'no-tty' });
  });

  it('is not interactive when stdout is not a terminal', () => {
    setTty(process.stdout, undefined);

    expect(resolvePromptMode({})).toEqual({ interactive: false, reason: 'no-tty' });
  });

  it('is not interactive in CI, even with a terminal', () => {
    mockedCiInfo.isCI = true;

    expect(resolvePromptMode({})).toEqual({ interactive: false, reason: 'ci' });
  });

  it('gives --non-interactive priority over the environment', () => {
    mockedCiInfo.isCI = true;

    expect(resolvePromptMode({ nonInteractive: true })).toEqual({
      interactive: false,
      reason: 'flag',
    });
  });

  it('lets --interactive turn off the detection in CI and without a terminal', () => {
    mockedCiInfo.isCI = true;
    setTty(process.stdin, undefined);
    setTty(process.stdout, undefined);

    expect(resolvePromptMode({ interactive: true })).toEqual({ interactive: true });
  });

  it('is not interactive for an agent with a terminal and no CI', () => {
    expect(resolvePromptMode({ agentSession: true })).toEqual({
      interactive: false,
      reason: 'agent',
    });
  });

  it('gives the agent reason before CI and the missing terminal', () => {
    mockedCiInfo.isCI = true;
    setTty(process.stdout, undefined);

    expect(resolvePromptMode({ agentSession: true })).toEqual({
      interactive: false,
      reason: 'agent',
    });
  });

  it('lets --interactive win over agent detection', () => {
    expect(resolvePromptMode({ interactive: true, agentSession: true })).toEqual({
      interactive: true,
    });
  });

  it('gives --non-interactive priority over agent detection', () => {
    expect(resolvePromptMode({ nonInteractive: true, agentSession: true })).toEqual({
      interactive: false,
      reason: 'flag',
    });
  });

  it('shows the prompts outside an agent session with a terminal and no CI', () => {
    expect(resolvePromptMode({ agentSession: false })).toEqual({ interactive: true });
  });

  it.each([
    [
      'CLAUDECODE',
      () => {
        process.env.CLAUDECODE = '1';
      },
      undefined,
    ],
    [
      'CURSOR_AGENT next to CURSOR_TRACE_ID',
      () => {
        process.env.CURSOR_TRACE_ID = 'abc';
        process.env.CURSOR_AGENT = '1';
        mockedDetermineAgent.mockResolvedValue({ isAgent: true, agent: { name: 'cursor' } });
      },
      undefined,
    ],
    [
      'STRAPI_AGENT',
      () => {
        process.env.STRAPI_AGENT = 'antigravity';
      },
      undefined,
    ],
    ['--agent', () => {}, 'gemini'],
  ] as const)(
    'skips the prompts when %s opts in, with a terminal and no CI',
    async (_label, setUp, agentFlag) => {
      mockedDetermineAgent.mockResolvedValue({ isAgent: false, agent: undefined });
      setUp();

      const { agentSession } = await detectInvocation({ agentFlag });

      expect(resolvePromptMode({ agentSession })).toEqual({ interactive: false, reason: 'agent' });
    }
  );

  // A person's terminal sets these, so they label telemetry but keep the prompts.
  it.each([
    ['CURSOR_TRACE_ID', 'cursor'],
    ['REPL_ID', 'replit'],
    ['COPILOT_GITHUB_TOKEN', 'github-copilot'],
  ])('keeps the prompts in a terminal that sets only %s', async (variable, name) => {
    process.env[variable] = 'value';
    mockedDetermineAgent.mockResolvedValue({ isAgent: true, agent: { name } });

    const { invocation, agentSession } = await detectInvocation();

    expect(invocation).toBe('agent');
    expect(resolvePromptMode({ agentSession })).toEqual({ interactive: true });
  });

  // A value that each matcher accepts: `1` matches every marker without a matcher, and OPENCODE.
  const matchingValue = (name: string) =>
    name === 'CURSOR_EXTENSION_HOST_ROLE' ? 'agent-exec' : '1';

  it.each(AGENT_SESSION_MARKERS.map(([name]) => name))(
    'starts an agent session for %s',
    async (name) => {
      process.env[name] = matchingValue(name);

      const { agentSession } = await detectInvocation();

      expect(agentSession).toBe(true);
    }
  );

  it.each(['', 'user', 'extension'])('ignores CURSOR_EXTENSION_HOST_ROLE=%j', async (value) => {
    process.env.CURSOR_EXTENSION_HOST_ROLE = value;

    const { agentSession } = await detectInvocation();

    expect(agentSession).toBe(false);
  });

  it.each(['', '  ', '0'])('ignores OPENCODE=%j', async (value) => {
    process.env.OPENCODE = value;

    const { agentSession } = await detectInvocation();

    expect(agentSession).toBe(false);
  });

  it('agrees with detectInvocation about the terminal', async () => {
    setTty(process.stdout, undefined);
    mockedDetermineAgent.mockResolvedValue({ isAgent: false, agent: undefined });

    expect(resolvePromptMode({})).toEqual({ interactive: false, reason: 'no-tty' });
    await expect(detectInvocation()).resolves.toEqual({
      invocation: 'unknown',
      agentName: null,
      agentSession: false,
    });
  });
});
