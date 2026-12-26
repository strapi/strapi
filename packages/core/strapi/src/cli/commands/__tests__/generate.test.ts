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
  runCLI: jest.fn(async () => ({ files: [] })),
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
const AGENT = { interactive: false, reason: 'agent' } as const;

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
      '--attribute',
      'title:string',
      '--attribute',
      'cover:media',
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

  test('for a coding agent with a terminal, the menu does not open', async () => {
    mockPromptMode(AGENT);

    await expectExit(1, () => run([]));

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(/^A coding agent is running the CLI, so the generator menu cannot open/)
    );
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
    ['for a coding agent', AGENT],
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

  test.each([
    [['api', 'shop', 'false'], 'api', { id: 'shop', isPluginApi: false }],
    [['api', 'shop', 'n'], 'api', { id: 'shop', isPluginApi: false }],
    [['controller', 'cart', 'new'], 'controller', { id: 'cart', destination: 'new' }],
    [
      ['controller', 'cart', 'API', 'shop'],
      'controller',
      { id: 'cart', destination: 'api', api: 'shop' },
    ],
    [
      ['service', 'mailer', '1', 'mail'],
      'service',
      { id: 'mailer', destination: 'api', api: 'mail' },
    ],
    [['policy', 'is-owner', 'root'], 'policy', { id: 'is-owner', destination: 'root' }],
    [['middleware', 'logger', '0'], 'middleware', { name: 'logger', destination: 'root' }],
  ])(
    'without a terminal, reads the positional answers %j as flags',
    async (args, generator, answers) => {
      mockPromptMode(NO_TTY);

      await run(args);

      expect(generators.runCLI).not.toHaveBeenCalled();
      expect(generators.generate).toHaveBeenCalledWith(generator, answers, {
        dir: cwd,
        overwrite: false,
      });
      expect(ctx.logger.info).toHaveBeenCalledWith(
        expect.stringMatching(/^Positional answers are deprecated .*: strapi generate /)
      );
    }
  );

  test('without a terminal, reads a plugin given as a positional answer', async () => {
    mockPromptMode(NO_TTY);
    await fs.ensureDir(path.join(cwd, 'src/plugins/shop'));

    await run(['api', 'cart', 'yes', 'shop']);
    await run(['controller', 'cart', 'plugin', 'shop']);

    expect(generators.generate).toHaveBeenCalledWith(
      'api',
      { id: 'cart', isPluginApi: true, plugin: 'shop' },
      expect.anything()
    );
    expect(generators.generate).toHaveBeenCalledWith(
      'controller',
      { id: 'cart', destination: 'plugin', plugin: 'shop' },
      expect.anything()
    );
  });

  test.each([
    [['controller', 'newsletter', 'api'], /the API name is missing/],
    [['controller', 'newsletter', 'plugin'], /the plugin name is missing/],
    [['controller', 'newsletter', 'root'], /"root" is not a destination/],
    [['policy', 'is-owner', 'new'], /"new" is not a destination/],
    [['controller', 'newsletter', '5'], /"5" is not a destination/],
    [['controller', 'newsletter', 'new', 'extra'], /"extra" is one too many/],
    [['controller', 'a', 'api', 'b', 'c'], /"c" is one too many/],
    [['api', 'shop', 'true'], /the plugin name is missing/],
    [['api', 'shop', 'maybe'], /yes or no/],
    [['api', 'shop', 'no', 'extra'], /"extra" is one too many/],
    [['migration', 'add-x', 'extra'], /"extra" is one too many/],
    [['content-type', 'article', 'extra'], /"extra" is one too many/],
    [['controller', 'newsletter', '_'], /asks for a prompt/],
  ])('without a terminal, rejects the positional answers %j', async (args, message) => {
    mockPromptMode(NO_TTY);

    await expectExit(1, () => run(args));

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(generators.generate).not.toHaveBeenCalled();
    expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringMatching(message));
    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(
        /The input or the output is not a terminal, so give the answers as flags/
      )
    );
  });

  test('with flags and --interactive in a terminal, prompts only for the other answers', async () => {
    mockPromptMode(INTERACTIVE);

    await run(['content-type', '--name', 'article', '--interactive']);
    await run(['--interactive', 'controller', '--api', 'shop']);

    expect(generators.generate).not.toHaveBeenCalled();
    expect(generators.runCLI).toHaveBeenCalledWith({
      generator: 'content-type',
      flags: expect.objectContaining({ name: 'article' }),
      dir: cwd,
    });
    expect(generators.runCLI).toHaveBeenCalledWith({
      generator: 'controller',
      flags: expect.objectContaining({ api: 'shop' }),
      dir: cwd,
    });
  });

  test.each([
    ['without a terminal', NO_TTY],
    ['in CI', { interactive: false, reason: 'ci' } as const],
    ['for a coding agent', AGENT],
  ])('with flags and --interactive %s, fails without prompting', async (_, mode) => {
    mockPromptMode(mode);

    await expectExit(1, () => run(['service', '--name', 'mailer', '--interactive']));

    expect(generators.runCLI).not.toHaveBeenCalled();
    expect(generators.generate).not.toHaveBeenCalled();
    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(/--interactive cannot ask for the answers that the flags leave out/)
    );
  });

  test('rejects a blank optional flag', async () => {
    mockPromptMode(INTERACTIVE);

    await expectExit(1, () => run(['controller', '--name', 'cart', '--api', '']));

    expect(generators.generate).not.toHaveBeenCalled();
    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(/^Invalid --api: the value is empty/)
    );
  });

  test('has a command for each generator of @strapi/generators', async () => {
    const generate = (await generateCommand({
      command: new Command(),
      argv: [],
      ctx,
    })) as Command;

    expect(generate.commands.map((sub) => sub.name())).toEqual([...generators.GENERATOR_NAMES]);
  });

  test('--help shows both forms of --bootstrap-api and the repeatable --attribute', async () => {
    const output: string[] = [];
    const generate = (await generateCommand({
      command: new Command(),
      argv: [],
      ctx,
    })) as Command;
    generate.configureOutput({ writeOut: (text) => output.push(text) });

    generate.outputHelp();

    expect(output.join('')).toContain('[--[no-]bootstrap-api]');
    expect(output.join('')).toContain('[--attribute <spec> ...]');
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
