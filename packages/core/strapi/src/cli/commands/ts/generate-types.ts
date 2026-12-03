import { createCommand } from 'commander';

import type { StrapiCommand } from '../../types';
import { runAction } from '../../utils/helpers';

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

  const appContext = await compileStrapi({ ignoreDiagnostics: true });
  const app = await createStrapi(appContext).register();

  try {
    await tsUtils.generators.generate({
      strapi: app,
      pwd: appContext.appDir,
      rootDir: outDir ?? undefined,
      logger: {
        silent,
        debug,
      },
      artifacts: { contentTypes: true, components: true },
    });
  } catch {
    // The generator has already logged the failure (unless silent): only the exit code is left
    process.exitCode = 1;
  } finally {
    await app.destroy();
  }
};

/**
 * `$ strapi ts:generate-types`
 */
const command: StrapiCommand = () => {
  return createCommand('ts:generate-types')
    .description(`Generate TypeScript typings for your schemas`)
    .option('-d, --debug', `Run the generation with debug messages`, false)
    .option('-s, --silent', `Run the generation silently, without any output`, false)
    .option(
      '-o, --out-dir <outDir>',
      'Specify a relative root directory in which the definitions will be generated. Changing this value might break types exposed by Strapi that relies on generated types.'
    )
    .action(runAction('ts:generate-types', action));
};

export { action, command };
