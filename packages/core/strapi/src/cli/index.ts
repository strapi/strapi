import { Command } from 'commander';

import { commands as strapiCommands } from './commands';

import { createLogger } from './utils/logger';
import { loadTsConfig, type TsConfig } from './utils/tsconfig';
import { CLIContext } from './types';
import { version } from '../../package.json';

const createCLI = async (argv: string[], command = new Command()) => {
  // Initial program setup
  command.storeOptionsAsProperties(false).allowUnknownOption(true);

  // Help command
  command.helpOption('-h, --help', 'Display help for command');
  command.addHelpCommand('help [command]', 'Display help for command');

  command.version(version, '-v, --version', 'Output the version number');

  const cwd = process.cwd();

  const hasDebug = argv.includes('--debug');
  const hasSilent = argv.includes('--silent');

  const logger = createLogger({ debug: hasDebug, silent: hasSilent, timestamp: false });

  // Lazy: defer `loadTsConfig` (which loads `typescript`) until first read
  let tsconfig: TsConfig | undefined;
  let loaded = false;
  const ctx = { cwd, logger } as CLIContext;
  Object.defineProperty(ctx, 'tsconfig', {
    enumerable: true,
    get() {
      if (!loaded) {
        loaded = true;
        tsconfig = loadTsConfig({ cwd, path: 'tsconfig.json', logger });
      }
      return tsconfig;
    },
  });

  // Load all commands
  for (const commandFactory of strapiCommands) {
    try {
      const subCommand = await commandFactory({ command, argv, ctx });

      // Add this command to the Commander command object
      if (subCommand) {
        command.addCommand(subCommand);
      }
    } catch (e) {
      console.error(`Failed to load command`, e);
    }
  }

  return command;
};

const runCLI = async (argv = process.argv, command = new Command()) => {
  const commands = await createCLI(argv, command);
  await commands.parseAsync(argv);
};

export { runCLI, createCLI };
