import path from 'node:path';
import fs from 'node:fs/promises';
import chalk from 'chalk';
import * as ts from 'typescript';

import { TYPES_ROOT_DIR, GENERATED_OUT_DIR } from './constants';
import {
  saveDefinitionToFileSystem,
  createLogger,
  getErrorMessage,
  timer,
  pathExists,
} from './utils';
import type { GeneratorReport, Logger } from './utils';
import { generateContentTypesDefinitions } from './content-types';
import { generateComponentsDefinitions } from './components';
import { generatePluginDefinitions } from './plugins';
import { generateServicesDefinitions } from './services';
import { generateControllersDefinitions } from './controllers';
import { generatePoliciesDefinitions } from './policies';
import { generateMiddlewaresDefinitions } from './middlewares';
import { generateStrictDefinitions } from './strict';
import {
  findStrictArtifactsOutsideProgram,
  formatStrictProgramWarning,
  getAppConfigPath,
} from './strict/program';

export { findStrictArtifactsOutsideProgram, formatStrictProgramWarning } from './strict/program';
export type {
  FindStrictArtifactsOutsideProgramOptions,
  StrictArtifactsOutsideProgram,
} from './strict/program';

const GENERATORS = {
  contentTypes: generateContentTypesDefinitions,
  components: generateComponentsDefinitions,
  plugins: generatePluginDefinitions,
  services: generateServicesDefinitions,
  controllers: generateControllersDefinitions,
  policies: generatePoliciesDefinitions,
  middlewares: generateMiddlewaresDefinitions,
  strict: generateStrictDefinitions,
};

/**
 * Artifacts written as `.ts` rather than `.d.ts`: they import the application's sources, and a
 * reference that no longer resolves (a moved source, a renamed contract) is reported by `tsc` even
 * with `skipLibCheck`, rather than silently typing the lookup as `any`. The other artifacts only
 * hold declarations generated from the schemas, and stay `.d.ts`.
 */
const SOURCE_ARTIFACTS = new Set(['services', 'controllers', 'policies', 'middlewares']);

/**
 * The application's linters would check the `.ts` artifacts, whose helpers use `any`.
 */
const LINT_DISABLE_HEADER = '/* eslint-disable */\n/* oxlint-disable */\n';

/**
 * Artifacts that a program needs for strict types: the opt-in and the registries it reads.
 */
const STRICT_ARTIFACTS = new Set(['strict', 'plugins', ...SOURCE_ARTIFACTS]);

const isSourceArtifact = (artifact: string) => SOURCE_ARTIFACTS.has(artifact);

/**
 * Whether the application's tsconfig, else its jsconfig, enables `allowJs`, which lets the
 * generators of application modules type a JS source from the JS file itself. TypeScript enables it
 * by default in a jsconfig. `false` without either file and when the file has errors, which the
 * compilation or the editor reports.
 *
 * Not `resolveConfigOptions`, which exits the process on tsconfig errors.
 */
const readAllowJs = (appDir: string, logger: Logger) => {
  const configPath = getAppConfigPath(appDir);

  if (configPath === undefined) {
    return false;
  }

  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => undefined,
  });

  if (parsed === undefined || parsed.errors.length > 0) {
    logger.debug(`Could not read ${configPath}, typing JS sources without \`allowJs\``);
    return false;
  }

  return parsed.options.allowJs === true;
};

const filenameOf = (artifact: string) =>
  isSourceArtifact(artifact) === true ? `${artifact}.ts` : `${artifact}.d.ts`;

/**
 * File name an earlier generation wrote the artifact to, removed with the artifact's own file
 */
const previousFilenameOf = (artifact: string) =>
  isSourceArtifact(artifact) === true ? `${artifact}.d.ts` : undefined;

export interface GenerateConfig {
  strapi: any;
  pwd: string;
  rootDir?: string;
  /**
   * Artifacts to generate. `true` generates the artifact, `false` removes the file a previous
   * run may have generated for it, unset leaves it untouched.
   * `services`, `controllers`, `policies`, `middlewares` and `strict` are the strict types artifacts
   * (`typescript.strictTypes`).
   */
  artifacts?: {
    contentTypes?: boolean;
    components?: boolean;
    plugins?: boolean;
    services?: boolean;
    strict?: boolean;
    controllers?: boolean;
    policies?: boolean;
    middlewares?: boolean;
  };
  logger?: {
    silent?: boolean;
    debug?: boolean;
    verbose?: boolean;
  };
  /**
   * Called with each warning the generation logs, also when the logger is silent, for a caller that
   * reports them with its own logger (`strapi develop`).
   */
  onWarning?: (message: string) => void;
}

/**
 * The warning for the strict artifacts among `artifacts` that the application program leaves out,
 * `undefined` when it includes them all or the config cannot be read.
 */
const findStrictProgramWarning = (appDir: string, generatedDir: string, artifacts: string[]) => {
  const outsideProgram = findStrictArtifactsOutsideProgram({
    appDir,
    generatedDir,
    filenames: artifacts.filter((artifact) => STRICT_ARTIFACTS.has(artifact)).map(filenameOf),
  });

  return outsideProgram !== undefined && outsideProgram.missing.length > 0
    ? formatStrictProgramWarning(outsideProgram, appDir)
    : undefined;
};

/**
 * Generate types definitions based on the given configuration
 *
 * @throws when a generator fails, when its definitions cannot be saved, or when the file of a disabled
 * artifact cannot be removed, after logging the error
 */
export const generate = async (config: GenerateConfig = {} as GenerateConfig) => {
  const {
    pwd,
    rootDir = TYPES_ROOT_DIR,
    strapi,
    artifacts = {},
    logger: loggerConfig,
    onWarning,
  } = config;
  const reports: Record<string, GeneratorReport> = {};
  const logger = createLogger({ ...loggerConfig, onWarning });
  const psTimer = timer().start();

  const registryPwd = path.join(pwd, rootDir, GENERATED_OUT_DIR);
  // Strict mode reads only the global schema registries, so schemas use that form with the opt-in.
  const strict = artifacts.strict === true;

  const enabledArtifacts = Object.keys(artifacts).filter(
    (p) => (artifacts as Record<string, boolean>)[p] === true
  );
  const disabledArtifacts = Object.keys(artifacts).filter(
    (p) => (artifacts as Record<string, boolean>)[p] === false && p in GENERATORS
  );

  // Only the generators of application modules read it
  const allowJs =
    enabledArtifacts.some(isSourceArtifact) === true ? readAllowJs(pwd, logger) : false;
  const generatorConfig = { strapi, pwd: registryPwd, appDir: pwd, logger, strict, allowJs };

  const returnWithMessage = () => {
    const nbWarnings = chalk.yellow(`${logger.warnings} warning(s)`);
    const nbErrors = chalk.red(`${logger.errors} error(s)`);

    const status = logger.errors > 0 ? chalk.red('errored') : chalk.green('completed successfully');

    psTimer.end();

    logger.info(`The task ${status} with ${nbWarnings} and ${nbErrors} in ${psTimer.duration}s.`);

    return reports;
  };

  logger.info('Starting the type generation process');
  logger.debug(`Enabled artifacts: ${enabledArtifacts.join(', ')}`);

  for (const artifact of enabledArtifacts) {
    const boldArtifact = chalk.bold(artifact); // used for log messages

    logger.info(`Generating types for ${boldArtifact}`);

    if (artifact in GENERATORS) {
      const generator = (GENERATORS as any)[artifact];

      try {
        const artifactGenTimer = timer().start();

        reports[artifact] = await generator(generatorConfig);

        artifactGenTimer.end();

        logger.debug(`Generated ${boldArtifact} in ${artifactGenTimer.duration}s`);
      } catch (e) {
        const reason = getErrorMessage(e);

        logger.error(
          `Failed to generate types for ${boldArtifact}: ${reason}. Stopping the type generation`
        );
        returnWithMessage();

        throw new Error(`Failed to generate types for ${artifact}: ${reason}`, { cause: e });
      }
    } else {
      logger.warn(`The types generator for ${boldArtifact} is not implemented, skipping`);
    }
  }

  for (const artifact of Object.keys(reports)) {
    const boldArtifact = chalk.bold(artifact); // used for log messages

    const artifactFsTimer = timer().start();

    const report = reports[artifact];
    const filename = filenameOf(artifact);
    const previousFilename = previousFilenameOf(artifact);
    const content =
      isSourceArtifact(artifact) === true
        ? `${LINT_DISABLE_HEADER}${report.output}`
        : report.output;

    try {
      const outPath = await saveDefinitionToFileSystem(registryPwd, filename, content);

      // A stale `.d.ts` would declare the registry entries a second time
      if (previousFilename !== undefined) {
        await fs.rm(path.join(registryPwd, previousFilename), { force: true });
      }

      const relativeOutPath = path.relative(process.cwd(), outPath);

      artifactFsTimer.end();

      logger.info(`Saved ${boldArtifact} types in ${chalk.bold(relativeOutPath)}`);
      logger.debug(`Saved ${boldArtifact} in ${artifactFsTimer.duration}s`);
    } catch (e) {
      const reason = getErrorMessage(e);

      logger.error(
        `An error occurred while saving ${boldArtifact} types to the filesystem: ${reason}. Stopping the type generation`
      );
      returnWithMessage();

      throw new Error(`Failed to save ${artifact} types to the filesystem: ${reason}`, {
        cause: e,
      });
    }
  }

  // A program without the strict files silently type-checks without strict types
  if (strict === true) {
    const warning = findStrictProgramWarning(pwd, registryPwd, Object.keys(reports));

    if (warning !== undefined) {
      logger.warn(warning);
    }
  }

  // Disabled artifacts are removed so that a stale generated file does not keep applying
  for (const artifact of disabledArtifacts) {
    const boldArtifact = chalk.bold(artifact); // used for log messages
    const previousFilename = previousFilenameOf(artifact);
    const outPaths = [
      filenameOf(artifact),
      ...(previousFilename === undefined ? [] : [previousFilename]),
    ].map((filename) => path.join(registryPwd, filename));

    try {
      for (const outPath of outPaths) {
        if ((await pathExists(outPath)) === false) {
          continue;
        }

        await fs.rm(outPath);

        logger.info(
          `Removed ${boldArtifact} types from ${chalk.bold(path.relative(process.cwd(), outPath))} (artifact disabled)`
        );
      }
    } catch (e) {
      const reason = getErrorMessage(e);

      logger.error(
        `An error occurred while removing ${boldArtifact} types from the filesystem: ${reason}. Stopping the type generation`
      );
      returnWithMessage();

      throw new Error(`Failed to remove ${artifact} types from the filesystem: ${reason}`, {
        cause: e,
      });
    }
  }

  return returnWithMessage();
};
