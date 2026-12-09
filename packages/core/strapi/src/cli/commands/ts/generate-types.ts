import { createCommand } from 'commander';

import { cleanupDistDirectory } from '../../../node/core/clean-dist';
import { getTimer } from '../../../node/core/timer';
import type { StrapiCommand } from '../../types';
import { runAction } from '../../utils/helpers';
import { createLogger } from '../../utils/logger';
import { getTypeArtifacts } from '../../utils/typescript-artifacts';

interface CmdOptions {
  debug?: boolean;
  silent?: boolean;
  verbose?: boolean;
  outDir?: string;
}

const action = async ({ debug, silent, verbose, outDir }: CmdOptions) => {
  if ((debug || verbose) && silent) {
    console.error('Flags conflict: both silent and debug mode are enabled, exiting...');
    process.exit(1);
  }

  // Defer heavy requires until the command actually runs
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const tsUtils = require('@strapi/typescript-utils');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createStrapi, compileStrapi } = require('@strapi/core');

  // tsc keeps the output of deleted sources, and the app is loaded from that output: clean the
  // dist dir first, as `strapi develop` does, so deleted config files and content types are gone
  const appDir = process.cwd();
  const cleanup = await cleanupDistDirectory({
    appDir,
    distDir: await tsUtils.resolveOutDir(appDir),
    logger: createLogger({ silent, debug, timestamp: false }),
    timer: getTimer(),
  });

  if (cleanup.status === 'failed') {
    // Generating from a dist dir that still holds deleted sources would write wrong types
    throw new Error('Could not clean the dist dir before compiling', { cause: cleanup.error });
  }

  const appContext = await compileStrapi({ ignoreDiagnostics: true });
  const strapiInstance = await createStrapi(appContext).register();
  // Outside the try: an invalid `typescript.strictTypes` throws with its own message, which the
  // generator has not logged
  const artifacts = getTypeArtifacts(strapiInstance);

  try {
    await tsUtils.generators.generate({
      strapi: strapiInstance,
      pwd: appContext.appDir,
      rootDir: outDir ?? undefined,
      logger: {
        silent,
        debug,
      },
      artifacts,
    });
  } catch {
    // The generator has already logged the failure (unless silent): only the exit code is left
    process.exitCode = 1;
  } finally {
    await strapiInstance.destroy();
  }
};

/**
 * `$ strapi ts:generate-types`
 */
const command: StrapiCommand = () => {
  return createCommand('ts:generate-types')
    .description(`Generate TypeScript typings for your schemas and plugin contracts`)
    .option('-d, --debug', `Run the generation with debug messages`, false)
    .option('-s, --silent', `Run the generation silently, without any output`, false)
    .option(
      '-o, --out-dir <outDir>',
      'Specify a relative root directory in which the definitions will be generated. Changing this value might break types exposed by Strapi that relies on generated types.'
    )
    .action(runAction('ts:generate-types', action));
};

export { action, command };
