import fs from 'node:fs';
import os from 'os';
import path from 'node:path';
import type ts from 'typescript';
import type { Logger } from './logger';

// Lazy: defer `typescript` (~115 ms) until a CLI command actually loads tsconfig
let lazyTs: typeof ts | undefined;
const tsLib = (): typeof ts => {
  if (!lazyTs) {
    lazyTs = require('typescript');
  }
  return lazyTs as typeof ts;
};

interface TsConfig {
  config: ts.ParsedCommandLine;
  path: string;
}

const fileExists = (filePath: string): boolean => {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
};

/**
 * Finds `filename` in `cwd` and its ancestors, like `ts.findConfigFile` does.
 *
 * Looking for the file without TypeScript means JavaScript projects, which do not install the
 * optional `typescript` peer dependency, never load it.
 */
const findConfigFile = (cwd: string, filename: string): string | undefined => {
  let directory = path.resolve(cwd);

  for (;;) {
    const configPath = path.join(directory, filename);

    if (fileExists(configPath)) {
      return configPath;
    }

    const parentDirectory = path.dirname(directory);

    if (parentDirectory === directory) {
      return undefined;
    }

    directory = parentDirectory;
  }
};

/**
 * @description Load a tsconfig.json file and return the parsed config.
 *
 * @internal
 */
const loadTsConfig = ({
  cwd,
  filename,
  logger,
}: {
  cwd: string;
  filename: string;
  logger: Logger;
}): TsConfig | undefined => {
  const configPath = findConfigFile(cwd, filename);

  if (!configPath) {
    return undefined;
  }

  const tsApi = tsLib();
  const configFile = tsApi.readConfigFile(configPath, tsApi.sys.readFile);

  const parsedConfig = tsApi.parseJsonConfigFileContent(configFile.config, tsApi.sys, cwd);

  logger.debug(`Loaded user TS config:`, os.EOL, parsedConfig);

  return {
    config: parsedConfig,
    path: configPath,
  };
};

export { loadTsConfig };
export type { TsConfig };
