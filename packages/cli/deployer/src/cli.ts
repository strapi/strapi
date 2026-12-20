import { Command } from 'commander';

import { getDeployer } from './deployer';
import { findDeployFile, loadDeployFile } from './loader/load';
import { createInitCommand } from './commands/init';
import {
  createConfigCommand,
  createHostsCommand,
  createListCommand,
  createRunCommand,
  createSshCommand,
  createTaskCommand,
  createTreeCommand,
} from './commands/tasks';

/**
 * The parts of the strapi CLI context this package uses. Structural, so this package
 * does not depend on @strapi/strapi.
 */
export interface CLIContext {
  cwd: string;
  logger: {
    debug: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
}

/** The command group: `strapi dep <task>`, like Deployer's `dep <task>`. */
export const GROUP = 'dep';

const HELP = new Set(['help', '-h', '--help']);

const readFileFlag = (argv: string[]): string | undefined => {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-f' || arg === '--file') {
      return argv[i + 1];
    }
    if (arg.startsWith('--file=')) {
      return arg.slice('--file='.length);
    }
  }
  return undefined;
};

/**
 * Whether this invocation runs a `strapi dep` command. Loading the deploy file runs user code,
 * so `strapi develop` and the other commands skip it.
 */
const runsGroup = (argv: string[]) =>
  argv[2] === GROUP || (HELP.has(argv[2] ?? '') && argv[3] === GROUP);

/**
 * Adds `strapi dep` and its subcommands to the strapi CLI. The strapi CLI calls this when the
 * project has @strapi/deployer installed.
 */
export const buildStrapiDeployerCommands = async ({
  command,
  ctx,
  argv,
}: {
  command: Command;
  ctx: CLIContext;
  argv: string[];
}) => {
  const group = new Command(GROUP)
    .description('Deploys to your own servers with zero downtime (run "strapi dep init" to start)')
    .addHelpCommand('help [command]', 'Display help for command');

  group.addCommand(createInitCommand(ctx.cwd));
  command.addCommand(group);

  // init writes the deploy file, so it never loads one.
  if (!runsGroup(argv) || argv[3] === 'init') {
    return;
  }

  let file: string | undefined;
  try {
    file = findDeployFile(ctx.cwd, readFileFlag(argv));
  } catch (error) {
    ctx.logger.error((error as Error).message);
    process.exitCode = 1;
    return;
  }

  if (!file) {
    const name = argv[3];
    if (name && !HELP.has(name)) {
      ctx.logger.error(
        'No deploy file found (deploy.ts, deploy.js or deploy.yaml). Run "strapi dep init" to create one.'
      );
      process.exitCode = 1;
    }
    return;
  }

  try {
    loadDeployFile(file);
  } catch (error) {
    ctx.logger.error(`Could not load ${file}: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }

  const builtins = [
    createRunCommand(),
    createSshCommand(),
    createTreeCommand(),
    createConfigCommand(),
    createHostsCommand(),
    createListCommand(),
  ];
  builtins.forEach((builtin) => group.addCommand(builtin));

  const taken = new Set(['init', 'help', ...builtins.map((builtin) => builtin.name())]);

  for (const task of getDeployer().tasks.values()) {
    if (task.isHidden) {
      continue;
    }
    if (taken.has(task.name)) {
      ctx.logger.warn(
        `The task "${task.name}" has the name of a "strapi dep" command. Rename it to run it from the CLI.`
      );
      continue;
    }
    group.addCommand(createTaskCommand(task));
  }
};
