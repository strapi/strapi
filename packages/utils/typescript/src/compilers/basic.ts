import fs from 'node:fs';
import * as ts from 'typescript';
import { merge } from 'lodash';

import { reportDiagnostics } from '../utils/report-diagnostics';
import { resolveConfigOptions } from '../utils/resolve-config-options';

export interface ConfigOptions {
  fileNames?: string[];
  options?: ts.CompilerOptions;
  ignoreDiagnostics?: boolean;
}

/**
 * What a compiler keeps from one run to the next: the last program, and every source file it
 * parsed. Most of a compilation is parsing the declaration files of the dependencies (the
 * `@strapi/*` types alone are thousands of files), and those don't change between two runs.
 */
export interface CompilerState {
  program?: ts.Program;
  optionsKey?: string;
  sourceFiles: Map<string, { version: string; sourceFile: ts.SourceFile }>;
}

export const createState = (): CompilerState => ({ sourceFiles: new Map() });

const createCachingHost = (options: ts.CompilerOptions, state: CompilerState) => {
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);

  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
    const stats = fs.statSync(fileName, { throwIfNoEntry: false });

    if (stats === undefined) {
      state.sourceFiles.delete(fileName);
      return getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
    }

    // A file is parsed again when it changed on disk, or when TypeScript asks for it with another
    // module format (e.g. a "type" added to the nearest package.json)
    const format =
      typeof languageVersionOrOptions === 'object'
        ? `${languageVersionOrOptions.languageVersion}:${languageVersionOrOptions.impliedNodeFormat}`
        : `${languageVersionOrOptions}`;
    const version = `${stats.mtimeMs}:${stats.size}:${format}`;
    const cached = state.sourceFiles.get(fileName);

    if (cached?.version === version && !shouldCreateNewSourceFile) {
      return cached.sourceFile;
    }

    const sourceFile = getSourceFile(
      fileName,
      languageVersionOrOptions,
      onError,
      shouldCreateNewSourceFile
    );

    if (sourceFile) {
      state.sourceFiles.set(fileName, { version, sourceFile });
    } else {
      state.sourceFiles.delete(fileName);
    }

    return sourceFile;
  };

  return host;
};

/**
 * Default TS -> JS Compilation for Strapi
 *
 * Given a state, the run reuses what the previous run with that state parsed. The output is the
 * same as a run without state.
 */
export function run(
  tsConfigPath: string,
  configOptions: ConfigOptions = {},
  state?: CompilerState
) {
  const { ignoreDiagnostics = false } = configOptions;
  // Parse the tsconfig.json file & resolve the configuration options
  const { fileNames, options, projectReferences } = resolveConfigOptions(tsConfigPath);

  const compilerOptions = merge(options, configOptions.options);

  if (ignoreDiagnostics) {
    Object.assign(compilerOptions, { noEmit: false, noEmitOnError: false });
  }

  if (state) {
    // Source files are parsed for given options: start over when they change. The emit options
    // set above don't count, `strapi develop` compiles with and without diagnostics in turn.
    const { noEmit, noEmitOnError, ...parseOptions } = compilerOptions;
    const optionsKey = JSON.stringify(parseOptions);
    if (state.optionsKey !== optionsKey) {
      state.program = undefined;
      state.sourceFiles.clear();
      state.optionsKey = optionsKey;
    }
  }

  const program = ts.createProgram({
    rootNames: configOptions.fileNames ? configOptions.fileNames : fileNames,
    projectReferences,
    options: compilerOptions,
    host: state ? createCachingHost(compilerOptions, state) : undefined,
    oldProgram: state?.program,
  });

  if (state) {
    state.program = program;
  }

  const emitResults = program.emit();

  if (ignoreDiagnostics) {
    return;
  }

  const diagnostics = ts.sortAndDeduplicateDiagnostics(
    ts.getPreEmitDiagnostics(program).concat(emitResults.diagnostics)
  );

  if (diagnostics.length > 0) {
    reportDiagnostics(diagnostics);
  }

  // If the compilation failed and diagnostics are not ignored, exit early
  if (emitResults.emitSkipped) {
    throw new Error('TypeScript compilation failed');
  }
}
