import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TS_CONFIG_FILENAME = 'tsconfig.json';

interface GetConfigPathOptions {
  filename?: string;
  ancestorsLookup?: boolean;
}

const fileExists = (filePath: string): boolean => {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
};

/**
 * Looks for `filename` in `dir` and its ancestors, like `ts.findConfigFile` does.
 *
 * This is done without `typescript` so that JavaScript applications, which do not install the
 * optional `typescript` peer dependency, can still detect whether they use TypeScript.
 */
const findConfigFile = (dir: string, filename: string): string | undefined => {
  let directory = path.resolve(dir);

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
 * Get the path of the typescript config file for a given directory
 */
export const getConfigPath = (
  dir: string,
  { filename = DEFAULT_TS_CONFIG_FILENAME, ancestorsLookup = false }: GetConfigPathOptions = {}
): string | undefined => {
  const dirAbsolutePath = path.resolve(dir);
  let configFilePath = findConfigFile(dirAbsolutePath, filename);

  if (configFilePath) configFilePath = path.resolve(configFilePath);

  if (!configFilePath || ancestorsLookup) {
    return configFilePath;
  }

  return configFilePath.startsWith(dirAbsolutePath) ? configFilePath : undefined;
};
