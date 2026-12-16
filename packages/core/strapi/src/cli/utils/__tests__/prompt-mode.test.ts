import fs from 'node:fs';
import path from 'node:path';
import ciInfo from 'ci-info';
import { AGENT_SESSION_MARKERS, detectAgentSession, resolvePromptMode } from '../prompt-mode';

jest.mock('ci-info', () => ({ __esModule: true, default: { isCI: false } }));

const ci = ciInfo as { isCI: boolean };

const setTTY = (stdin: boolean | undefined, stdout: boolean | undefined) => {
  // Writable, because other test files in the same Jest worker assign `process.stdin.isTTY`.
  Object.defineProperty(process.stdin, 'isTTY', {
    value: stdin,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(process.stdout, 'isTTY', {
    value: stdout,
    configurable: true,
    writable: true,
  });
};

// Puts back the property exactly as it was: without a terminal, the stream has no own `isTTY`.
const restoreProperty = (stream: object, descriptor: PropertyDescriptor | undefined) => {
  if (descriptor) {
    Object.defineProperty(stream, 'isTTY', descriptor);
  } else {
    delete (stream as { isTTY?: boolean }).isTTY;
  }
};

// The tests can run inside a coding agent, so they start from an environment without its markers.
const AGENT_VARIABLES = ['STRAPI_AGENT', ...AGENT_SESSION_MARKERS.map(([name]) => name)];
const savedEnv = { ...process.env };

beforeEach(() => {
  AGENT_VARIABLES.forEach((name) => delete process.env[name]);
});

afterAll(() => {
  AGENT_VARIABLES.forEach((name) => {
    if (savedEnv[name] === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = savedEnv[name];
    }
  });
});

describe('detectAgentSession', () => {
  test.each([
    ['CLAUDECODE', '1'],
    ['ANTIGRAVITY_AGENT', '1'],
    ['CURSOR_EXTENSION_HOST_ROLE', 'agent-exec'],
    ['OPENCODE', '1'],
    ['STRAPI_AGENT', 'my-agent'],
  ])('detects %s=%s', (name, value) => {
    expect(detectAgentSession({ [name]: value })).toBe(true);
  });

  test.each([
    ['CLAUDECODE', ' '],
    ['STRAPI_AGENT', ''],
    ['CURSOR_EXTENSION_HOST_ROLE', 'user'],
    ['OPENCODE', '0'],
    ['CURSOR_TRACE_ID', 'abc'],
  ])('ignores %s=%j', (name, value) => {
    expect(detectAgentSession({ [name]: value })).toBe(false);
  });
});

describe('AGENT_SESSION_MARKERS', () => {
  test('are the markers of create-strapi-app, so both CLIs detect the same agents', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../../../../../../cli/create-strapi-app/src/utils/invocation.ts'),
      'utf8'
    );
    const list = source.slice(source.indexOf('export const AGENT_SESSION_MARKERS'));
    const block = list.slice(list.indexOf('= ['), list.indexOf('];'));
    const names = [...block.matchAll(/\['([A-Z_]+)'/g)].map(([, name]) => name);

    expect(names).toEqual(AGENT_SESSION_MARKERS.map(([name]) => name));
    expect(source).toContain('process.env.STRAPI_AGENT');
  });
});

describe('resolvePromptMode', () => {
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

  beforeEach(() => {
    ci.isCI = false;
    setTTY(true, true);
  });

  afterAll(() => {
    restoreProperty(process.stdin, stdinDescriptor);
    restoreProperty(process.stdout, stdoutDescriptor);
  });

  test('prompts in a terminal outside CI', () => {
    expect(resolvePromptMode({})).toEqual({ interactive: true });
  });

  test('--non-interactive always wins', () => {
    expect(resolvePromptMode({ nonInteractive: true, interactive: true })).toEqual({
      interactive: false,
      reason: 'flag',
    });
  });

  test('does not prompt in CI, even with a terminal', () => {
    ci.isCI = true;

    expect(resolvePromptMode({})).toEqual({ interactive: false, reason: 'ci' });
  });

  test.each([
    [undefined, true],
    [true, undefined],
  ])('does not prompt without a terminal (stdin %s, stdout %s)', (stdin, stdout) => {
    setTTY(stdin, stdout);

    expect(resolvePromptMode({})).toEqual({ interactive: false, reason: 'no-tty' });
  });

  test('--interactive keeps the prompts in CI and without a terminal', () => {
    ci.isCI = true;
    setTTY(undefined, undefined);

    expect(resolvePromptMode({ interactive: true })).toEqual({ interactive: true });
  });

  test('does not prompt for a coding agent, even in a terminal outside CI', () => {
    process.env.CLAUDECODE = '1';

    expect(resolvePromptMode({})).toEqual({ interactive: false, reason: 'agent' });
  });

  test('--interactive keeps the prompts for a coding agent', () => {
    expect(resolvePromptMode({ interactive: true, agentSession: true })).toEqual({
      interactive: true,
    });
  });

  test('--non-interactive wins over the agent reason', () => {
    expect(resolvePromptMode({ nonInteractive: true, agentSession: true })).toEqual({
      interactive: false,
      reason: 'flag',
    });
  });
});
