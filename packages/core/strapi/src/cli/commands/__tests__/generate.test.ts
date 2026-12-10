import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import * as generators from '@strapi/generators';

import { command as generateCommand } from '../generate';
import { resolvePromptMode } from '../../utils/prompt-mode';
import { expectExit } from './commands.test.utils';
import type { CLIContext } from '../../types';

jest.mock('@strapi/generators', () => ({
  ...jest.requireActual('@strapi/generators'),
  generate: jest.fn(async () => ({ success: true, files: [] })),
  runCLI: jest.fn(async () => undefined),
}));

jest.mock('../../utils/helpers', () => ({
  assertCwdContainsStrapiProject: jest.fn(),
}));

jest.mock('../../utils/prompt-mode', () => ({
  ...jest.requireActual('../../utils/prompt-mode'),
  resolvePromptMode: jest.fn(),
}));

const INTERACTIVE = { interactive: true } as const;
const NO_TTY = { interactive: false, reason: 'no-tty' } as const;

describe('strapi generate', () => {
  let cwd: string;
  let ctx: CLIContext;

  const run = async (args: string[]) => {
    const argv = ['node', 'strapi', 'generate', ...args];
    const program = new Command();
    program.exitOverride();
    program.addCommand((await generateCommand({ command: program, argv, ctx })) as Command);

    await program.parseAsync(argv);

    return argv;
  };

  const mockPromptMode = (mode: ReturnType<typeof resolvePromptMode>) => {
    jest.mocked(resolvePromptMode).mockImplementation(({ nonInteractive, interactive }) => {
      if (nonInteractive) {
        return { interactive: false, reason: 'flag' };
      }

      return interactive ? { interactive: true } : mode;
    });
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-generate-'));
    ctx = {
      cwd,
      logger: { error: jest.fn(), info: jest.fn(), success: jest.fn(), log: jest.fn() },
    } as unknown as CLIContext;
  });

  afterEach(async () => {
    await fs.remove(cwd);
  });

  test('runs a generator from its flags without prompting', async () => {
    mockPromptMode(INTERACTIVE);

    await run([
      'content-type',
      '--name',
      'article',
      '--kind',
      'collectionType',
      '--attributes',
      'title:string,cover:media',
      '--api',
      'article',
    ]);

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(generators.generate).toHaveBeenCalledWith(
      'content-type',
      expect.objectContaining({
        displayName: 'article',
        singularName: 'article',
        destination: 'new',
        id: 'article',
        attributes: [
          { attributeName: 'title', attributeType: 'string' },
          { attributeName: 'cover', attributeType: 'media', multiple: true },
        ],
      }),
      { dir: cwd, overwrite: false }
    );
  });

  test('without a terminal, fails with the name of the missing flag', async () => {
    mockPromptMode(NO_TTY);

    await expectExit(1, () => run(['content-type']));

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(generators.generate).not.toHaveBeenCalled();
    expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringMatching(/^Missing --name/));
  });

  test('--non-interactive before or after the generator name stops the prompts', async () => {
    mockPromptMode(INTERACTIVE);

    await expectExit(1, () => run(['--non-interactive', 'policy']));
    await expectExit(1, () => run(['policy', '--non-interactive']));

    expect(generators.runCLI).not.toHaveBeenCalled();
  });

  test('without a terminal, the menu does not open', async () => {
    mockPromptMode(NO_TTY);

    await expectExit(1, () => run([]));

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringMatching(/menu cannot open/));
  });

  test('in a terminal without flags, opens the prompts of the generator', async () => {
    mockPromptMode(INTERACTIVE);

    const argv = await run(['api']);

    expect(generators.runCLI).toHaveBeenCalled();
    expect(argv).toEqual(['node', 'strapi', 'api']);
  });

  test('in a terminal without flags, opens the prompts of content-type', async () => {
    mockPromptMode(INTERACTIVE);

    const argv = await run(['content-type']);

    expect(generators.runCLI).toHaveBeenCalled();
    expect(argv).toEqual(['node', 'strapi', 'content-type']);
  });

  test('in a terminal, passes positional answers to the prompts', async () => {
    mockPromptMode(INTERACTIVE);

    const argv = await run(['api', 'newsletter', 'false']);

    expect(generators.runCLI).toHaveBeenCalled();
    expect(generators.generate).not.toHaveBeenCalled();
    expect(argv).toEqual(['node', 'strapi', 'api', 'newsletter', 'false']);
  });

  test.each([
    ['without a terminal', NO_TTY],
    ['in CI', { interactive: false, reason: 'ci' } as const],
    ['with --non-interactive', INTERACTIVE, ['--non-interactive']],
  ])(
    '%s, uses one positional answer as --name without prompting',
    async (_, mode, extraArgs: string[] = []) => {
      mockPromptMode(mode);

      await run(['migration', 'add-default-categories', ...extraArgs]);

      expect(generators.runCLI).not.toHaveBeenCalled();
      expect(generators.generate).toHaveBeenCalledWith(
        'migration',
        expect.objectContaining({ name: 'add-default-categories' }),
        { dir: cwd, overwrite: false }
      );
    }
  );

  test('without a terminal, rejects a second positional answer', async () => {
    mockPromptMode(NO_TTY);

    await expectExit(1, () => run(['controller', 'newsletter', 'api']));

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(generators.generate).not.toHaveBeenCalled();
    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(/^Unexpected argument "api": The input or the output is not a terminal/)
    );
  });

  test('rejects positional answers with answer flags', async () => {
    mockPromptMode(INTERACTIVE);

    await expectExit(1, () => run(['service', 'mailer', '--api', 'mail']));

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(generators.generate).not.toHaveBeenCalled();
    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(/^Unexpected argument "mailer": flags and positional answers/)
    );
  });

  test('--no-bootstrap-api counts as an answer flag', async () => {
    mockPromptMode(INTERACTIVE);

    await run(['content-type', '--name', 'article', '--no-bootstrap-api']);

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(generators.generate).toHaveBeenCalledWith(
      'content-type',
      expect.objectContaining({ bootstrapApi: false }),
      expect.anything()
    );
  });

  test('--interactive keeps the menu without a terminal', async () => {
    mockPromptMode(NO_TTY);

    const argv = await run(['--interactive']);

    expect(generators.runCLI).toHaveBeenCalled();
    expect(argv).toEqual(['node', 'strapi']);
  });

  test('rejects an unknown generator and conflicting mode flags', async () => {
    mockPromptMode(INTERACTIVE);

    await expectExit(1, () => run(['model']));
    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(/Unknown generator "model"/)
    );

    await expectExit(1, () => run(['api', '--name', 'a', '--interactive', '--non-interactive']));
    expect(generators.generate).not.toHaveBeenCalled();
  });

  test('names an unknown generator given with a flag', async () => {
    mockPromptMode(INTERACTIVE);

    await expectExit(1, () => run(['foo', '--name', 'x']));

    expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringMatching(/Unknown generator "foo"/));
    expect(generators.runCLI).not.toHaveBeenCalled();
  });

  test('asks for a generator when a flag comes first', async () => {
    mockPromptMode(INTERACTIVE);

    await expectExit(1, () => run(['--name', 'x']));

    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(/^Unknown option "--name"\. Name a generator before its flags/)
    );
    expect(generators.runCLI).not.toHaveBeenCalled();
  });

  test('reports an existing file without a stack trace', async () => {
    mockPromptMode(NO_TTY);
    jest
      .mocked(generators.generate)
      .mockRejectedValueOnce(new generators.GeneratorError('Nothing was generated'));

    await expectExit(1, () => run(['service', '--name', 'mailer']));

    expect(ctx.logger.error).toHaveBeenCalledWith('Nothing was generated');
  });
});
