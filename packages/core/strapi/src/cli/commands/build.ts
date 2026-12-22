import { createCommand, Option } from 'commander';
import type { StrapiCommand } from '../types';

import type { BuildOptions } from '../../node/build';
import { handleUnexpectedError } from '../../node/core/errors';
import {
  assertNoWebpackConfig,
  assertViteBundler,
  LegacyBundlerError,
} from '../../node/core/legacy-bundler';

type BuildCLIOptions = BuildOptions & { bundler?: string };

const action = async (options: BuildCLIOptions) => {
  try {
    const { bundler, ...buildOptions } = options;
    assertViteBundler(bundler, options.logger);
    await assertNoWebpackConfig(options.cwd);

    // Loaded lazily: every command is registered on CLI startup, so a static import would make
    // `strapi start` load the whole admin build toolchain (including admin source via staticFiles).
    const { build: nodeBuild } = await import('../../node/build');
    await nodeBuild(buildOptions);
  } catch (err) {
    if (err instanceof LegacyBundlerError) {
      options.logger.error(err.message);
      process.exit(1);
    }

    handleUnexpectedError(err);
  }
};

/**
 * `$ strapi build`
 */
const command: StrapiCommand = ({ ctx }) => {
  return (
    createCommand('build')
      // Removed: the admin is built with Vite only. Kept hidden to explain the change
      .addOption(new Option('--bundler <bundler>').hideHelp())
      .option('-d, --debug', 'Enable debugging mode with verbose logs', false)
      .option('--minify', 'Minify the output', true)
      .option('--silent', "Don't log anything", false)
      .option('--sourcemap', 'Produce sourcemaps', false)
      .option('--stats', 'Print build statistics to the console', false)
      .option('--install-deps', 'Auto-install missing admin dependencies', false)
      .description('Build the strapi admin app')
      .action(async (options: BuildCLIOptions) => {
        return action({ ...options, ...ctx });
      })
  );
};

export { command };
