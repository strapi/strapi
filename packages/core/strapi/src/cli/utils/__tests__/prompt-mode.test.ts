import ciInfo from 'ci-info';
import { resolvePromptMode } from '../prompt-mode';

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
});
