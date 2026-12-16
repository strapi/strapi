import { join, basename } from 'node:path';
import os from 'node:os';
import chalk from 'chalk';
import commander from 'commander';
import crypto from 'crypto';
import fse from 'fs-extra';

import * as prompts from './prompts';
import { createStrapi } from './create-strapi';
import { checkNodeRequirements } from './utils/check-requirements';
import { checkInstallPath } from './utils/check-install-path';
import { installID } from './utils/install-id';
import { detectInvocation, resolvePromptMode } from './utils/invocation';
import type { NonInteractiveReason } from './utils/invocation';
import { trackError } from './utils/usage';
import { addDatabaseDependencies, getDatabaseInfos } from './utils/database';

import type { Options, Scope } from './types';
import { logger } from './utils/logger';
import { DEFAULT_ADMIN_FIRSTNAME, readAdminOptions } from './utils/admin-command';

const { version } = fse.readJSONSync(join(__dirname, '..', 'package.json'));

const NON_INTERACTIVE_REASONS: Record<NonInteractiveReason, string> = {
  flag: `You used ${chalk.bold('--non-interactive')}`,
  agent: 'A coding agent is running the CLI',
  ci: 'A CI environment was detected',
  'no-tty': 'The input or the output is not a terminal',
};

const command = new commander.Command('create-strapi-app')
  .version(version)
  .arguments('[directory]')
  .usage('[directory] [options]')
  .option('--quickstart', 'Quickstart app creation (deprecated)')
  .option('--no-run', 'Do not start the application after it is created.')

  // setup options
  .option('--ts, --typescript', 'Initialize the project with TypeScript (default)')
  .option('--js, --javascript', 'Initialize the project with Javascript')

  // Package manager options
  .option('--use-npm', 'Use npm as the project package manager')
  .option('--use-yarn', 'Use yarn as the project package manager')
  .option('--use-pnpm', 'Use pnpm as the project package manager')

  // dependencies options
  .option('--install', 'Install dependencies')
  .option('--no-install', 'Do not install dependencies')

  // Example app
  .option('--example', 'Use an example app')
  .option('--no-example', 'Do not use an example app')

  // git options
  .option('--git-init', 'Initialize a git repository')
  .option('--no-git-init', 'Do no initialize a git repository')

  // Legacy no-ops (hidden from --help): accept old flags so existing CI/scripts keep working
  .addOption(new commander.Option('--enable-ab-tests', 'ignored').hideHelp())
  .addOption(new commander.Option('--no-enable-ab-tests', 'ignored').hideHelp())
  .addOption(new commander.Option('--skip-cloud', 'ignored').hideHelp())

  // Automation
  .option('--non-interactive', 'Skip all interactive prompts and use defaults')
  .option(
    '--interactive',
    'Keep the prompts for a coding agent, in CI or without a terminal, instead of switching to --non-interactive mode'
  )
  .option(
    '--agent <name>',
    'Name of the coding agent that runs this command. Skips the prompts unless --interactive is set, and is used for anonymous usage statistics'
  )

  // Database options
  .option('--dbclient <dbclient>', 'Database client')
  .option('--dbhost <dbhost>', 'Database host')
  .option('--dbport <dbport>', 'Database port')
  .option('--dbname <dbname>', 'Database name')
  .option('--dbusername <dbusername>', 'Database username')
  .option('--dbpassword <dbpassword>', 'Database password')
  .option('--dbssl <dbssl>', 'Database SSL')
  .option('--dbfile <dbfile>', 'Database file path for sqlite')
  .option('--skip-db', 'Skip database configuration')

  // Admin user options
  .option(
    '--admin-email <email>',
    'Email of the first admin user. Needs --admin-password or STRAPI_INITIAL_ADMIN_PASSWORD'
  )
  .option(
    '--admin-password <password>',
    'Password of the first admin user. Needs --admin-email. Package managers can write the command line, with this password, to their logs (npm keeps a debug log in ~/.npm/_logs). Prefer the STRAPI_INITIAL_ADMIN_PASSWORD environment variable: it keeps the password out of these logs and the process list, and out of your shell history if you set it without typing the value'
  )
  .option(
    '--admin-firstname <first name>',
    `First name of the first admin user (default: "${DEFAULT_ADMIN_FIRSTNAME}")`
  )

  .option('--template <template>', 'Specify a Strapi template')
  .option('--template-branch <templateBranch>', 'Specify a branch for the template')
  .option('--template-path <templatePath>', 'Specify a path to the template inside the repository')

  .description('create a new application');

async function run(args: string[]): Promise<void> {
  const options = command.parse(args).opts<Options>();
  const directory = command.args[0];

  logger.title(
    'Strapi',
    `${chalk.green(chalk.bold(`v${version}`))} ${chalk.bold("🚀 Let's create your new project")}\n`
  );

  if (
    (options.javascript !== undefined || options.typescript !== undefined) &&
    options.template !== undefined
  ) {
    logger.fatal(
      `You cannot use ${chalk.bold('--javascript')} or ${chalk.bold(
        '--typescript'
      )} with ${chalk.bold('--template')}`
    );
  }

  if (options.javascript === true && options.typescript === true) {
    logger.fatal(
      `You cannot use both ${chalk.bold('--typescript')} (--ts) and ${chalk.bold(
        '--javascript'
      )} (--js) flags together`
    );
  }

  // Only prompt the example app option if there is no template option
  if (options.example === true && options.template !== undefined) {
    logger.fatal(`You cannot use ${chalk.bold('--example')} with ${chalk.bold('--template')}`);
  }

  if (options.template !== undefined && options.template.startsWith('-')) {
    logger.fatal(`Template name ${chalk.bold(`"${options.template}"`)} is invalid`);
  }

  if ([options.useNpm, options.usePnpm, options.useYarn].filter(Boolean).length > 1) {
    logger.fatal(
      `You cannot specify multiple package managers at the same time ${chalk.bold(
        '(--use-npm, --use-pnpm, --use-yarn)'
      )}`
    );
  }

  if (options.quickstart && !directory) {
    logger.fatal(
      `Please specify the ${chalk.bold('<directory>')} of your project when using ${chalk.bold(
        '--quickstart'
      )}`
    );
  }

  if (options.interactive && options.nonInteractive) {
    logger.fatal(
      `You cannot use both ${chalk.bold('--interactive')} and ${chalk.bold(
        '--non-interactive'
      )} flags together`
    );
  }

  // Also removes the password variable, so no child process inherits it.
  const adminOptions = readAdminOptions(options);

  if (!adminOptions.ok) {
    return logger.fatal(adminOptions.error);
  }

  const { admin } = adminOptions;

  if (admin && options.install === false) {
    logger.fatal(
      `You cannot use ${chalk.bold('--admin-email')} with ${chalk.bold(
        '--no-install'
      )}: the admin user is created with the installed dependencies`
    );
  }

  // Detected before the prompt mode: a coding agent gets no prompts, as in CI.
  const { invocation, agentName, agentSession } = await detectInvocation({
    agentFlag: options.agent,
  });
  const promptMode = resolvePromptMode({ ...options, agentSession });

  if (!promptMode.interactive) {
    const reasonText = NON_INTERACTIVE_REASONS[promptMode.reason];

    if (!directory) {
      logger.fatal(
        `Please specify the ${chalk.bold(
          '<directory>'
        )} of your project. ${reasonText}, so the CLI cannot ask for it.`
      );
    }

    if (promptMode.reason !== 'flag') {
      logger.info(
        `${reasonText}. Running in ${chalk.bold(
          '--non-interactive'
        )} mode: the CLI uses your flags and the default values for the other options. To show the prompts, use ${chalk.bold(
          '--interactive'
        )}.`
      );
    }
  }

  const skipPrompts = options.quickstart || !promptMode.interactive;

  checkNodeRequirements();

  const appDirectory = directory || (await prompts.directory());

  const rootPath = await checkInstallPath(appDirectory);

  const tmpPath = join(os.tmpdir(), `strapi${crypto.randomBytes(6).toString('hex')}`);

  const randomUUID = crypto.randomUUID();
  const uuid = (process.env.STRAPI_UUID_PREFIX || '') + randomUUID;
  const installId = installID(uuid);

  const scope: Scope = {
    rootPath,
    name: basename(rootPath),
    packageManager: getPkgManager(options),
    database: await getDatabaseInfos(options, skipPrompts),
    template: options.template,
    templateBranch: options.templateBranch,
    templatePath: options.templatePath,
    isQuickstart: options.quickstart,
    useExample: false,
    runApp: options.quickstart === true && options.run !== false,
    strapiVersion: version,
    packageJsonStrapi: {
      template: options.template,
    },
    uuid,
    docker: process.env.DOCKER === 'true',
    installId,
    tmpPath,
    gitInit: true,
    devDependencies: {},
    dependencies: {
      '@strapi/strapi': version,
      '@strapi/database': version,
      '@strapi/plugin-users-permissions': version,
      '@strapi/plugin-cloud': version,
      // third party
      react: '^18.0.0',
      'react-dom': '^18.0.0',
      // Match @strapi/* peer ranges (^6.30.3) so npm peer resolution stays clean
      'react-router-dom': '^6.30.3',
      'styled-components': '^6.0.0',
    },
    invocation,
    agentName,
  };

  if (options.template !== undefined) {
    scope.useExample = false;
  } else if (options.example === true) {
    scope.useExample = true;
  } else if (options.example === false || skipPrompts) {
    scope.useExample = false;
  } else {
    scope.useExample = await prompts.example();
  }

  if (!options.template) {
    scope.useTypescript = await resolveOption(
      options.javascript === true ? false : options.typescript,
      skipPrompts,
      true,
      prompts.typescript
    );
  }

  scope.installDependencies = await resolveOption(options.install, skipPrompts, true, () =>
    prompts.installDependencies(scope.packageManager)
  );

  if (scope.useTypescript) {
    scope.devDependencies = {
      ...scope.devDependencies,
      typescript: '^5',
      '@types/node': '^22',
      '@types/react': '^18',
      '@types/react-dom': '^18',
    };
  }

  if (admin && !scope.installDependencies) {
    logger.fatal(
      `The admin user from ${chalk.bold(
        '--admin-email'
      )} is created with the installed dependencies. Install the dependencies, or remove the admin flags.`
    );
  }

  scope.admin = admin;

  scope.gitInit = await resolveOption(options.gitInit, skipPrompts, true, prompts.gitInit);

  addDatabaseDependencies(scope);

  try {
    await createStrapi(scope);
  } catch (error: unknown) {
    if (!(error instanceof Error)) {
      throw error;
    }

    await trackError({ scope, error });

    logger.fatal(error.message);
  }
}

/**
 * Resolves a boolean CLI option: explicit flag wins, then non-interactive default, then interactive prompt.
 */
async function resolveOption(
  explicitValue: boolean | undefined,
  skipPrompts: boolean | undefined,
  defaultValue: boolean,
  promptFn: () => Promise<boolean>
): Promise<boolean> {
  if (explicitValue !== undefined) return explicitValue;
  if (skipPrompts) return defaultValue;
  return promptFn();
}

function getPkgManager(options: Options) {
  if (options.useNpm === true) {
    return 'npm';
  }

  if (options.usePnpm === true) {
    return 'pnpm';
  }

  if (options.useYarn === true) {
    return 'yarn';
  }

  const userAgent = process.env.npm_config_user_agent || '';

  if (userAgent.startsWith('yarn')) {
    return 'yarn';
  }

  if (userAgent.startsWith('pnpm')) {
    return 'pnpm';
  }

  return 'npm';
}

export { run, createStrapi };
export type { Scope };
