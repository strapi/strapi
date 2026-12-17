import { createCommand, Option } from 'commander';
import cluster from 'node:cluster';
import type { StrapiCommand } from '../types';
import type { DevelopOptions } from '../../node/develop';
import { handleUnexpectedError } from '../../node/core/errors';
import {
  assertNoWebpackConfig,
  assertViteBundler,
  LegacyBundlerError,
} from '../../node/core/legacy-bundler';

type DevelopCLIOptions = DevelopOptions & { bundler?: string };

const action = async (options: DevelopCLIOptions) => {
  try {
    const { bundler, ...developOptions } = options;

    if (cluster.isPrimary) {
      assertViteBundler(bundler, options.logger);
      await assertNoWebpackConfig(options.cwd);
    }

    // Loaded lazily: every command is registered on CLI startup, so a static import would make
    // `strapi start` load the whole admin build toolchain (including admin source via staticFiles).
    const { develop: nodeDevelop } = await import('../../node/develop');
    await nodeDevelop(developOptions);
  } catch (err) {
    if (err instanceof LegacyBundlerError) {
      options.logger.error(err.message);
      process.exit(1);
    }

    handleUnexpectedError(err);
  }
};

/**
 * `$ strapi develop`
 */
const command: StrapiCommand = ({ ctx }) => {
  return (
    createCommand('develop')
      .alias('dev')
      // Removed: the admin is built with Vite only. Kept hidden to explain the change
      .addOption(new Option('--bundler <bundler>').hideHelp())
      .option('-d, --debug', 'Enable debugging mode with verbose logs', false)
      .option('--silent', "Don't log anything", false)
      .option('--polling', 'Watch for file changes in network directories', false)
      .option('--watch-admin', 'Watch the admin panel for hot changes', true)
      .option('--no-watch-admin', 'Do not watch the admin panel for hot changes')
      .option('--build-admin', 'Build the admin panel', true)
      .option('--no-build-admin', 'Do not build the admin panel in case watch is disabled')
      .option(
        '--open',
        'Open the admin in your browser when develop starts (development only), even if an admin user exists'
      )
      .option('--no-open', 'Do not open the admin in your browser, even on the first run')
      .option('--install-deps', 'Auto-install missing admin dependencies', true)
      .option('--no-install-deps', 'Do not auto-install missing admin dependencies')
      .description('Start your Strapi application in development mode')
      .action(async (options: DevelopCLIOptions) => {
        return action({ ...options, ...ctx });
      })
  );
};

export { command };
