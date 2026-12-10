import { createCommand } from 'commander';
import type { Command } from 'commander';
import { relative } from 'node:path';
import chalk from 'chalk';
import type { GeneratorOptions } from '@strapi/generators';

import { assertCwdContainsStrapiProject } from '../utils/helpers';
import { NON_INTERACTIVE_REASONS, resolvePromptMode } from '../utils/prompt-mode';
import type { CLIContext, StrapiCommand } from '../types';

interface FlagDefinition {
  key: keyof GeneratorOptions;
  flags: string;
  description: string;
  required?: boolean;
}

interface GeneratorDefinition {
  name: string;
  description: string;
  flags: FlagDefinition[];
  example: string;
}

const name = (description: string): FlagDefinition => ({
  key: 'name',
  flags: '--name <name>',
  description,
  required: true,
});

const api = (fallback: string): FlagDefinition => ({
  key: 'api',
  flags: '--api <api>',
  description: `Add it to this API, which is created if it does not exist (default: ${fallback})`,
});

const plugin = (what: string): FlagDefinition => ({
  key: 'plugin',
  flags: '--plugin <plugin>',
  description: `Add ${what} to this plugin in src/plugins`,
});

// The order is the order of the interactive menu. The flags are listed here, and not in
// @strapi/generators, because that package is loaded only when the command runs.
const GENERATORS: GeneratorDefinition[] = [
  {
    name: 'api',
    description: 'Generate a basic API',
    flags: [name('API name: letters and dashes'), plugin('the API')],
    example: 'strapi generate api --name newsletter',
  },
  {
    name: 'controller',
    description: 'Generate a controller for an API',
    flags: [
      name('Controller name: letters and dashes'),
      api('a new API with the controller name'),
      plugin('the controller'),
    ],
    example: 'strapi generate controller --name newsletter --api newsletter',
  },
  {
    name: 'content-type',
    description: 'Generate a content type for an API',
    flags: [
      name('Display name of the content type, for example "Blog post"'),
      {
        key: 'singularName',
        flags: '--singular-name <name>',
        description: 'Singular name in kebab-case (default: from --name, for example "blog-post")',
      },
      {
        key: 'pluralName',
        flags: '--plural-name <name>',
        description: 'Plural name in kebab-case (default: plural of --singular-name)',
      },
      {
        key: 'kind',
        flags: '--kind <kind>',
        description: 'collectionType or singleType (default: collectionType)',
      },
      {
        key: 'attributes',
        flags: '--attributes <list>',
        description:
          'Comma-separated name:type list, for example "title:string,status:enumeration:draft|published,cover:media:single". Media takes single or multiple (default: multiple)',
      },
      api('a new API with the singular name'),
      plugin('the content type'),
      // Declare --bootstrap-api before --no-bootstrap-api. Commander sets the default of a lone
      // --no-* option to true, so the other order makes every run look like it has an answer flag.
      {
        key: 'bootstrapApi',
        flags: '--bootstrap-api',
        description: 'Also generate the controller, service and router (default)',
      },
      {
        key: 'bootstrapApi',
        flags: '--no-bootstrap-api',
        description: 'Generate only the schema, without the controller, service and router',
      },
      {
        key: 'folder',
        flags: '--folder <folder>',
        description:
          'Add the content type to this folder of the Content Manager. Use "Parent/Child" for a nested folder. A top-level folder is created if it does not exist',
      },
    ],
    example:
      'strapi generate content-type --name article --attributes title:string,cover:media --api article',
  },
  {
    name: 'policy',
    description: 'Generate a policy for an API',
    flags: [
      name('Policy name: letters and dashes'),
      api('the root of the project'),
      plugin('the policy'),
    ],
    example: 'strapi generate policy --name is-owner',
  },
  {
    name: 'middleware',
    description: 'Generate a middleware for an API',
    flags: [
      name('Middleware name: letters and dashes'),
      api('the root of the project'),
      plugin('the middleware'),
    ],
    example: 'strapi generate middleware --name request-logger',
  },
  {
    name: 'migration',
    description: 'Generate a migration',
    flags: [name('Migration name: letters, numbers, dashes and underscores')],
    example: 'strapi generate migration --name add-default-categories',
  },
  {
    name: 'service',
    description: 'Generate a service for an API',
    flags: [
      name('Service name: letters, numbers, dashes and underscores'),
      api('a new API with the service name'),
      plugin('the service'),
    ],
    example: 'strapi generate service --name newsletter --api newsletter',
  },
];

interface ModeOptions {
  interactive?: boolean;
  nonInteractive?: boolean;
}

const addModeOptions = (command: Command) => {
  return command
    .option('--non-interactive', 'Never prompt: use the flags and the defaults')
    .option(
      '--interactive',
      'Keep the prompts in CI or without a terminal, instead of switching to --non-interactive mode'
    );
};

const formatGeneratorUsage = ({ name: generatorName, flags }: GeneratorDefinition) => {
  // A boolean has two flags. Only the last one listed is shown, which is the --no-* flag that
  // changes the default.
  const shown = new Map<string, FlagDefinition>();
  for (const flag of flags) {
    shown.set(flag.key, flag);
  }

  const parts = [...shown.values()].map(({ flags: flag, required }) =>
    required ? flag : `[${flag}]`
  );

  return `  ${generatorName.padEnd(14)}${parts.join(' ')}`;
};

const HELP_TEXT = [
  '',
  'Generators and their flags:',
  ...GENERATORS.map(formatGeneratorUsage),
  '',
  'Run "strapi generate <generator> --help" to see what each flag does.',
  '',
  'With flags, the generator does not prompt: it uses the flags and the defaults, and fails with',
  'an error that names a missing or invalid flag. In CI, without a terminal or with',
  '--non-interactive, it never prompts, even without flags. It never replaces an existing file.',
  'In a terminal, positional answers, for example "strapi generate migration add-x", go to the',
  'prompts as before. Otherwise, one positional answer is used as --name.',
  '',
  'Example:',
  `  ${GENERATORS.find((generator) => generator.name === 'content-type')!.example}`,
].join('\n');

/** Stops the process with an error. The message is meant for the person or agent that ran the CLI. */
const fail = (ctx: CLIContext, message: string, hint?: string): never => {
  ctx.logger.error(message);

  if (hint) {
    ctx.logger.info(hint);
  }

  process.exit(1);
};

const assertModeFlags = (ctx: CLIContext, options: ModeOptions) => {
  if (options.interactive && options.nonInteractive) {
    fail(ctx, 'You cannot use both --interactive and --non-interactive.');
  }
};

/**
 * Starts the interactive Plop menu, or the prompts of one generator. Plop reads `process.argv`,
 * so the arguments are rewritten to what Plop expects: `<generator> [bypass answers...]`.
 */
const runInteractive = (argv: string[], plopArgs: string[]) => {
  argv.splice(2, argv.length - 2, ...plopArgs);

  // NOTE: this needs to be lazy loaded in order for plop to work correctly
  return import('@strapi/generators').then((gen) => gen.runCLI());
};

const runWithFlags = async (
  ctx: CLIContext,
  definition: GeneratorDefinition,
  options: GeneratorOptions,
  { canPrompt }: { canPrompt: boolean }
) => {
  const gen = await import('@strapi/generators');
  const helpHint = `Run "strapi generate ${definition.name} --help" to list the flags. Example: ${definition.example}`;
  const promptHint = canPrompt
    ? ` To answer the questions in the terminal instead, run "strapi generate ${definition.name}" without flags.`
    : '';

  try {
    const answers = gen.resolveAnswers(definition.name, options, { dir: ctx.cwd });
    const { files } = await gen.generate(definition.name, answers, {
      dir: ctx.cwd,
      overwrite: false,
    });

    ctx.logger.success(`Generated ${definition.name} "${options.name?.trim()}".`);

    for (const file of files) {
      ctx.logger.log(`  ${relative(ctx.cwd, file)}`);
    }
  } catch (error) {
    if (error instanceof gen.GeneratorError) {
      return fail(ctx, error.message, error.flag ? `${helpHint}${promptHint}` : undefined);
    }

    // The generators also throw plain errors for problems found while they plan the files, for
    // example a content type that already exists in a folder.
    return fail(ctx, error instanceof Error ? error.message : String(error));
  }
};

const createGeneratorCommand = (
  definition: GeneratorDefinition,
  { argv, ctx }: { argv: string[]; ctx: CLIContext }
) => {
  const command = createCommand(definition.name)
    .description(definition.description)
    .usage('[options]')
    .addHelpText('after', `\nExample:\n  ${definition.example}`);

  for (const flag of definition.flags) {
    command.option(flag.flags, flag.description);
  }

  addModeOptions(command);

  return command.action(async (subOptions: GeneratorOptions & ModeOptions, cmd: Command) => {
    assertCwdContainsStrapiProject('generate');

    // `--interactive` and `--non-interactive` belong to the parent command when they come
    // before the generator name, so read both.
    const options = { ...cmd.parent?.opts(), ...subOptions } as GeneratorOptions & ModeOptions;
    assertModeFlags(ctx, options);

    const hasAnswerFlags = definition.flags.some(({ key }) => options[key] !== undefined);
    const promptMode = resolvePromptMode(options);
    const [firstArg, secondArg] = cmd.args;

    if (firstArg !== undefined && hasAnswerFlags) {
      fail(
        ctx,
        `Unexpected argument "${firstArg}": flags and positional answers cannot be used together. Give the answers as flags, for example --name ${firstArg}.`
      );
    }

    // Positional arguments are Plop bypass answers, for example `strapi generate migration add-x`.
    // Plop prompts for every answer they leave out, so they go to Plop only when it can prompt.
    if (!hasAnswerFlags && promptMode.interactive) {
      return runInteractive(argv, [definition.name, ...cmd.args]);
    }

    if (promptMode.interactive) {
      return runWithFlags(ctx, definition, options, { canPrompt: true });
    }

    // The generator cannot prompt from here. Before flags existed, scripts in CI ran commands such
    // as `strapi generate migration add-x`, so the first positional answer, which is the name in
    // every generator, is used as --name. Other answers have no fixed order, so they must be flags.
    if (secondArg !== undefined) {
      fail(
        ctx,
        `Unexpected argument "${secondArg}": ${NON_INTERACTIVE_REASONS[promptMode.reason]}, so only the name can be given as a positional answer. Give the other answers as flags.`,
        `Run "strapi generate ${definition.name} --help" to list the flags. Example: ${definition.example}`
      );
    }

    const flagOptions = firstArg !== undefined ? { ...options, name: firstArg } : options;

    if (!hasAnswerFlags && promptMode.reason !== 'flag') {
      ctx.logger.info(
        `${NON_INTERACTIVE_REASONS[promptMode.reason]}. Running in --non-interactive mode: the generator uses your flags and the defaults. To show the prompts, use --interactive.`
      );
    }

    return runWithFlags(ctx, definition, flagOptions, { canPrompt: false });
  });
};

/**
 * `$ strapi generate [generator] [flags]`
 */
const command: StrapiCommand = ({ argv, ctx }) => {
  const generate = createCommand('generate')
    .description(
      'Generate an API, controller, content type, policy, middleware, migration or service'
    )
    .usage('[generator] [options]')
    .argument('[generator]', 'Generator to run. Without it, an interactive menu opens')
    // A generator flag given with an unknown generator, for example `strapi generate foo --name x`,
    // must reach the action, which names the unknown generator. Otherwise Commander only reports
    // the unknown option. Options of a known generator are parsed by its own command.
    .allowUnknownOption()
    .addHelpText('after', HELP_TEXT);

  addModeOptions(generate);

  for (const definition of GENERATORS) {
    generate.addCommand(createGeneratorCommand(definition, { argv, ctx }));
  }

  return generate.action((generatorName: string | undefined, options: ModeOptions) => {
    assertCwdContainsStrapiProject('generate');
    assertModeFlags(ctx, options);

    const names = GENERATORS.map((definition) => definition.name).join(', ');

    // An unknown option comes first, for example `strapi generate --name x`.
    if (generatorName?.startsWith('-')) {
      return fail(
        ctx,
        `Unknown option "${generatorName}". Name a generator before its flags, for example: strapi generate <generator> --name <name>. Generators: ${names}.`,
        'Run "strapi generate --help" to list the generators and their flags.'
      );
    }

    if (generatorName !== undefined) {
      return fail(
        ctx,
        `Unknown generator "${generatorName}". Generators: ${names}.`,
        'Run "strapi generate --help" to list the generators and their flags.'
      );
    }

    const promptMode = resolvePromptMode(options);

    if (!promptMode.interactive) {
      return fail(
        ctx,
        `${NON_INTERACTIVE_REASONS[promptMode.reason]}, so the generator menu cannot open. Name a generator and give its answers as flags: ${chalk.bold('strapi generate <generator> --name <name>')}. Generators: ${names}.`,
        'Run "strapi generate --help" to list the flags of each generator.'
      );
    }

    return runInteractive(argv, []);
  });
};

export { command, GENERATORS };
