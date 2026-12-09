import ciInfo from 'ci-info';

/*
 * Keep these rules the same as `resolvePromptMode` in create-strapi-app
 * (packages/cli/create-strapi-app/src/utils/invocation.ts), so both CLIs decide in the same way
 * whether they can ask questions.
 */

export type NonInteractiveReason = 'flag' | 'ci' | 'no-tty';

type InteractiveMode = { interactive: true };
type NonInteractiveMode = { interactive: false; reason: NonInteractiveReason };

export type PromptMode = InteractiveMode | NonInteractiveMode;

export const NON_INTERACTIVE_REASONS: Record<NonInteractiveReason, string> = {
  flag: 'You used --non-interactive',
  ci: 'A CI environment was detected',
  'no-tty': 'The input or the output is not a terminal',
};

/**
 * Tells whether the CLI can ask questions. Signals, strongest first:
 * 1. `--non-interactive`: never ask.
 * 2. `--interactive`: do not switch off the prompts in CI or without a terminal.
 * 3. CI: nobody answers, even with a terminal.
 * 4. No terminal on stdin or stdout: the prompts cannot read answers or cannot be seen.
 */
export function resolvePromptMode({
  nonInteractive,
  interactive,
}: {
  nonInteractive?: boolean;
  interactive?: boolean;
}): PromptMode {
  if (nonInteractive === true) {
    return { interactive: false, reason: 'flag' };
  }

  if (interactive === true) {
    return { interactive: true };
  }

  if (ciInfo.isCI) {
    return { interactive: false, reason: 'ci' };
  }

  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    return { interactive: false, reason: 'no-tty' };
  }

  return { interactive: true };
}
