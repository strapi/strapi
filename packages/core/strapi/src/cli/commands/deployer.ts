import { createRequire } from 'node:module';
import path from 'node:path';

import { version } from '../../../package.json';
import type { StrapiCommand } from '../types';

interface DeployerModule {
  buildStrapiDeployerCommands: StrapiCommand;
}

const major = (value: string) => value.split('.')[0];

/**
 * Adds the `@strapi/deployer` commands (`strapi dep deploy`, `strapi dep rollback`, …) when the project
 * installed that package. @strapi/strapi does not depend on it, so it is resolved from the project.
 */
export const deployerCommands: StrapiCommand = async ({ command, argv, ctx }) => {
  const projectRequire = createRequire(path.join(ctx.cwd, 'package.json'));

  let deployerVersion: string;
  try {
    deployerVersion = (projectRequire('@strapi/deployer/package.json') as { version: string })
      .version;
  } catch {
    // Not installed: no deployer commands.
    return;
  }

  if (major(deployerVersion) !== major(version)) {
    ctx.logger.warn(
      `@strapi/deployer ${deployerVersion} does not match @strapi/strapi ${version}. ` +
        `Install @strapi/deployer@${major(version)} to use the deploy commands.`
    );
    return;
  }

  const deployer = projectRequire('@strapi/deployer') as DeployerModule;
  await deployer.buildStrapiDeployerCommands({ command, argv, ctx });
};
