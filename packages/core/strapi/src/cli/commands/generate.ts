import { createCommand } from 'commander';
import type { Command } from 'commander';
import { relative } from 'node:path';
import chalk from 'chalk';
import type { GeneratorFlags, GeneratorName } from '@strapi/generators';

import { assertCwdContainsStrapiProject } from '../utils/helpers';
import { NON_INTERACTIVE_REASONS, resolvePromptMode } from '../utils/prompt-mode';
import type { CLIContext, StrapiCommand } from '../types';

interface FlagDefinition {
  key: keyof GeneratorFlags;
  flags: string;
  description: string;
  required?: boolean;
  /** The flag can be given more than once. Its value is the list of the values given. */
  repeatable?: boolean;
}

interface GeneratorDefinition {
  name: GeneratorName;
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
// @strapi/generators, because that package is loaded only when the command runs. Keep the names
// the same as GENERATOR_NAMES in @strapi/generators: a test checks it.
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
        key: 'attribute',
        flags: '--attribute <spec>',
        description:
          'An attribute as name:type. Repeat it for each attribute, for example --attribute title:string --attribute status:enumeration:draft,published --attribute cover:media:single. An enumeration lists its values, separated by commas. Media takes single or multiple (default: multiple)',
        repeatable: true,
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
      'strapi generate content-type --name article --attribute title:string --attribute cover:media --api article',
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
      'Keep the prompts for a coding agent, in CI or without a terminal. With answer flags, ask only for the answers the flags leave out (needs a terminal, outside CI and outside an agent)'
    );
};

const formatGeneratorUsage = ({ name: generatorName, flags }: GeneratorDefinition) => {
  // A boolean has two flags, --x and --no-x, which are shown together as --[no-]x.
  const shown = new Map<string, string>();

  for (const { key, flags: flag, required, repeatable } of flags) {
    const usage = shown.has(key) ? flag.replace(/^--no-/, '--[no-]') : flag;
    const repeated = repeatable ? `${usage} ...` : usage;

    shown.set(key, required ? repeated : `[${repeated}]`);
  }

  return `  ${generatorName.padEnd(14)}${[...shown.values()].join(' ')}`;
};

const HELP_TEXT = [
  '',
  'Generators and their flags:',
  ...GENERATORS.map(formatGeneratorUsage),
  '',
  'Run "strapi generate <generator> --help" to see what each flag does.',
  '',
  'With flags, the generator does not prompt: it uses the flags and the defaults, and fails with',
  'an error that names a missing or invalid flag. With flags and --interactive, it asks only for',
  'the answers that the flags leave out. This needs a terminal. In CI, without a terminal or with',
  '--non-interactive, it never prompts, even without flags. It never replaces an existing file.',
  'In a terminal, positional answers, for example "strapi generate migration add-x", go to the',
  'prompts as before. Otherwise, they are read as flags: "<name> <destination> <api or plugin>",',
  'for example "strapi generate controller shop api shop" is "--name shop --api shop".',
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

const helpHint = (definition: GeneratorDefinition) => {
  return `Run "strapi generate ${definition.name} --help" to list the flags. Example: ${definition.example}`;
};

/**
 * Runs a generator from its flags. With `prompt`, the generator asks for the answers that the flags
 * leave out. Without it, the generator uses the defaults and never prompts.
 */
const runWithFlags = async (
  ctx: CLIContext,
  definition: GeneratorDefinition,
  flags: GeneratorFlags,
  { prompt, canPrompt }: { prompt: boolean; canPrompt: boolean }
) => {
  const gen = await import('@strapi/generators');
  const promptHint = canPrompt
    ? ` To be asked for the answers that the flags leave out, add --interactive.`
    : '';

  try {
    const { files } = prompt
      ? await gen.runCLI({ generator: definition.name, flags, dir: ctx.cwd })
      : await gen.generate(
          definition.name,
          gen.resolveAnswers(definition.name, flags, { dir: ctx.cwd }),
          { dir: ctx.cwd, overwrite: false }
        );

    const generated = flags.name?.trim();
    ctx.logger.success(
      generated ? `Generated ${definition.name} "${generated}".` : `Generated ${definition.name}.`
    );

    for (const file of files) {
      ctx.logger.log(`  ${relative(ctx.cwd, file)}`);
    }
  } catch (error) {
    if (error instanceof gen.GeneratorError) {
      return fail(
        ctx,
        error.message,
        error.flag ? `${helpHint(definition)}${prompt ? '' : promptHint}` : undefined
      );
    }

    // The generators also throw plain errors for problems found while they plan the files, for
    // example a content type that already exists in a folder.
    return fail(ctx, error instanceof Error ? error.message : String(error));
  }
};

const DESTINATION_CHOICES: Partial<Record<GeneratorName, string[]>> = {
  controller: ['new', 'api', 'plugin'],
  service: ['new', 'api', 'plugin'],
  policy: ['root', 'api', 'plugin'],
  middleware: ['root', 'api', 'plugin'],
};

// The yes and no answers that Plop accepts for a confirm prompt.
const YES = new Set(['yes', 'y', 'true', 't']);
const NO = new Set(['no', 'n', 'false', 'f']);

type PositionalResult = { flags: GeneratorFlags } | { error: string };

/**
 * Reads positional answers as flags, for a generator that cannot prompt. The answers are in the
 * order of the prompts, as Plop reads them: `api <name> <is-plugin-api> [plugin]`, and
 * `<generator> <name> <destination> [api or plugin]` for a controller, service, policy or
 * middleware. A destination is a choice value or its index, as in Plop.
 */
const mapPositionalAnswers = (generator: GeneratorName, args: string[]): PositionalResult => {
  const [name, second, third, ...rest] = args;

  const blank = args.find((arg) => /^_+$/.test(arg));
  if (blank !== undefined) {
    return { error: `the answer "${blank}" asks for a prompt` };
  }

  if (rest.length > 0) {
    return { error: `the answer "${rest[0]}" is one too many` };
  }

  if (second === undefined) {
    return { flags: { name } };
  }

  if (generator === 'api') {
    const isPluginApi = second.toLowerCase();

    if (NO.has(isPluginApi)) {
      return third === undefined
        ? { flags: { name } }
        : { error: `the answer "${third}" is one too many` };
    }

    if (!YES.has(isPluginApi)) {
      return { error: `"${second}" does not answer "Is this API for a plugin?" with yes or no` };
    }

    return third === undefined
      ? { error: 'the plugin name is missing' }
      : { flags: { name, plugin: third } };
  }

  const choices = DESTINATION_CHOICES[generator];

  if (choices === undefined) {
    return { error: `the answer "${second}" is one too many` };
  }

  const destination = /^\d+$/.test(second)
    ? choices[Number(second)]
    : choices.find((choice) => choice === second.toLowerCase());

  if (destination === undefined) {
    return {
      error: `"${second}" is not a destination. Destinations: ${choices.join(', ')}`,
    };
  }

  if (destination === 'api' || destination === 'plugin') {
    return third === undefined
      ? { error: `the ${destination === 'api' ? 'API' : 'plugin'} name is missing` }
      : { flags: { name, [destination]: third } };
  }

  return third === undefined
    ? { flags: { name } }
    : { error: `the answer "${third}" is one too many` };
};

/** Writes the flags of a command, for a hint. */
const formatFlags = (flags: GeneratorFlags) => {
  return Object.entries(flags)
    .map(
      ([key, value]) => `--${key} ${/^[\w-]+$/.test(String(value)) ? value : JSON.stringify(value)}`
    )
    .join(' ');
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
    if (flag.repeatable) {
      command.option(flag.flags, flag.description, (value: string, previous: string[] = []) => [
        ...previous,
        value,
      ]);
    } else {
      command.option(flag.flags, flag.description);
    }
  }

  addModeOptions(command);

  return command.action(async (subOptions: GeneratorFlags & ModeOptions, cmd: Command) => {
    assertCwdContainsStrapiProject('generate');

    // `--interactive` and `--non-interactive` belong to the parent command when they come
    // before the generator name, so read both.
    const options = { ...cmd.parent?.opts(), ...subOptions } as GeneratorFlags & ModeOptions;
    assertModeFlags(ctx, options);

    const hasAnswerFlags = definition.flags.some(({ key }) => options[key] !== undefined);
    const promptMode = resolvePromptMode(options);
    const args = cmd.args;

    if (args.length > 0 && hasAnswerFlags) {
      fail(
        ctx,
        `Unexpected argument "${args[0]}": flags and positional answers cannot be used together. Give the answers as flags, for example --name ${args[0]}.`
      );
    }

    if (hasAnswerFlags) {
      if (options.interactive !== true) {
        return runWithFlags(ctx, definition, options, {
          prompt: false,
          canPrompt: promptMode.interactive,
        });
      }

      // With --interactive, the flags are answers and the prompts ask for the others. This needs a
      // terminal, so check the environment without --interactive. A prompt that nobody can answer
      // would make CI hang.
      const environment = resolvePromptMode({});

      if (!environment.interactive) {
        return fail(
          ctx,
          `${NON_INTERACTIVE_REASONS[environment.reason]}, so --interactive cannot ask for the answers that the flags leave out.`,
          `Remove --interactive to run with the flags and the defaults. ${helpHint(definition)}`
        );
      }

      return runWithFlags(ctx, definition, options, { prompt: true, canPrompt: true });
    }

    // Positional arguments are Plop bypass answers, for example `strapi generate migration add-x`.
    // Plop prompts for every answer they leave out, so they go to Plop only when it can prompt.
    if (promptMode.interactive) {
      return runInteractive(argv, [definition.name, ...args]);
    }

    if (args.length === 0) {
      if (promptMode.reason !== 'flag') {
        ctx.logger.info(
          `${NON_INTERACTIVE_REASONS[promptMode.reason]}. Running in --non-interactive mode: the generator uses your flags and the defaults. To show the prompts, use --interactive.`
        );
      }

      return runWithFlags(ctx, definition, options, { prompt: false, canPrompt: false });
    }

    // The generator cannot prompt from here. Before flags existed, scripts in CI ran commands such
    // as `strapi generate controller shop api shop`, so the positional answers are read as flags.
    const mapped = mapPositionalAnswers(definition.name, args);

    if ('error' in mapped) {
      return fail(
        ctx,
        `Cannot read the positional answers "${args.join(' ')}": ${mapped.error}. ${NON_INTERACTIVE_REASONS[promptMode.reason]}, so give the answers as flags.`,
        helpHint(definition)
      );
    }

    ctx.logger.info(
      `Positional answers are deprecated without a terminal. Use flags instead: strapi generate ${definition.name} ${formatFlags(mapped.flags)}`
    );

    return runWithFlags(ctx, definition, mapped.flags, { prompt: false, canPrompt: false });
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

export { command };
