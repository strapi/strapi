import type ts from 'typescript';

import { getTypeScript } from './lazy-typescript';
import { reportDiagnostics } from './report-diagnostics';

export const resolveConfigOptions = (configPath: string) => {
  const tsApi = getTypeScript();

  // Parse the tsconfig.json file and resolve every file name & compiler options
  const { errors, ...configOptions } = tsApi.getParsedCommandLineOfConfigFile(
    configPath,
    undefined,
    tsApi.sys as unknown as ts.ParseConfigFileHost
  )!;

  // If there are errors in the tsconfig.json
  // file, report them and exit early
  if (errors.length > 0) {
    reportDiagnostics(errors);
    process.exit(1);
  }

  return configOptions;
};
