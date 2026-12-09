import path from 'node:path';
import assert from 'node:assert';
import { inspect } from 'node:util';
import * as ts from 'typescript';
import fs from 'node:fs/promises';
import fse from 'fs-extra';
import chalk from 'chalk';

const { factory } = ts;

const MODULE_DECLARATION = '@strapi/strapi';
const PUBLIC_NAMESPACE = 'Public';
const GLOBAL_NAMESPACE = 'Strapi';
const REGISTRIES_NAMESPACE = 'Registries';

/**
 * Aggregate the given TypeScript nodes into a single string
 */
export const emitDefinitions = (definitions: ts.Node[]): string => {
  const nodeArray = factory.createNodeArray(definitions);

  const sourceFile = ts.createSourceFile(
    'placeholder.ts',
    '',
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.TS
  );

  const printer = ts.createPrinter({ omitTrailingSemicolon: true });

  return printer.printList(ts.ListFormat.MultiLine, nodeArray, sourceFile);
};

/**
 * Save the given string representation of TS nodes in a file
 * If the given directory doesn't exist, it'll be created automatically
 *
 * @return The path of the created file
 */
export const saveDefinitionToFileSystem = async (
  dir: string,
  file: string,
  content: string
): Promise<string> => {
  const filepath = path.join(dir, file);

  fse.ensureDirSync(dir);
  await fse.writeFile(filepath, content);

  return filepath;
};

/**
 * Format the given definitions.
 * Uses the existing config if one is defined in the project.
 */
export const format = async (content: string): Promise<string> => {
  const prettier = await import('prettier'); // ESM-only

  const configFile = await prettier.resolveConfigFile();
  const config: any = configFile
    ? await prettier.resolveConfig(configFile)
    : // Default config
      {
        singleQuote: true,
        useTabs: false,
        tabWidth: 2,
      };

  Object.assign(config, { parser: 'typescript' });

  return prettier.format(content, config);
};

/**
 * Read the message of a thrown value. Prettier plugins can throw anything, not only an Error, so a
 * thrown object with a string `message` keeps its message.
 */
export const getErrorMessage = (error: unknown): string => {
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }

  return String(error);
};

/**
 * Format the given definitions, or return them unformatted when formatting throws (for example
 * when a Prettier plugin of the project fails on the generated code).
 * Unformatted definitions are still valid, so a formatting error must not abort the generation.
 */
export const formatOrWarn = async (
  content: string,
  { logger, filename }: { logger: Logger; filename: string }
): Promise<{ output: string; formatted: boolean }> => {
  try {
    return { output: await format(content), formatted: true };
  } catch (error) {
    logger.warn(
      `Could not format ${chalk.bold(filename)}, writing it unformatted: ${getErrorMessage(error)}`
    );

    return { output: content, formatted: false };
  }
};

/**
 * Generate the extension block for a shared component from strapi/strapi
 *
 * Without strict types, the block augments the `Public` namespace of `@strapi/strapi`, as in
 * previous releases. With strict types, it augments the global `Strapi.Registries` namespace, the
 * only schema registries strict mode reads. The strict schema generators also write the `Public`
 * block, for programs that load the schemas without the strict switch.
 */
export const generateSharedExtensionDefinition = (
  registry: string,
  definitions: Array<{ uid: string; definition: ts.InterfaceDeclaration }>,
  { strict = false }: { strict?: boolean } = {}
): ts.ModuleDeclaration => {
  const properties = definitions.map(({ uid, definition }) =>
    factory.createPropertySignature(
      undefined,
      factory.createStringLiteral(uid, true),
      undefined,
      factory.createTypeReferenceNode(
        factory.createIdentifier(definition.name.escapedText as string)
      )
    )
  );

  if (strict === true) {
    return generateGlobalRegistryExtension(registry, properties);
  }

  return factory.createModuleDeclaration(
    [factory.createModifier(ts.SyntaxKind.DeclareKeyword)],
    factory.createStringLiteral(MODULE_DECLARATION, true),
    factory.createModuleBlock([
      factory.createModuleDeclaration(
        [factory.createModifier(ts.SyntaxKind.ExportKeyword)],
        factory.createIdentifier(PUBLIC_NAMESPACE),
        factory.createModuleBlock(
          properties.length > 0
            ? [
                factory.createInterfaceDeclaration(
                  [factory.createModifier(ts.SyntaxKind.ExportKeyword)],
                  factory.createIdentifier(registry),
                  undefined,
                  undefined,
                  properties
                ),
              ]
            : []
        ),
        ts.NodeFlags.Namespace
      ),
    ]),
    ts.NodeFlags.ExportContext
  );
};

/**
 * `declare global { namespace Strapi { namespace Registries { interface <registry> { … } } } }`
 */
const generateGlobalRegistryExtension = (
  registry: string,
  properties: ts.PropertySignature[]
): ts.ModuleDeclaration => {
  const registryNamespace = factory.createModuleDeclaration(
    undefined,
    factory.createIdentifier(REGISTRIES_NAMESPACE),
    factory.createModuleBlock(
      properties.length > 0
        ? [
            factory.createInterfaceDeclaration(
              undefined,
              factory.createIdentifier(registry),
              undefined,
              undefined,
              properties
            ),
          ]
        : []
    ),
    ts.NodeFlags.Namespace
  );

  const strapiNamespace = factory.createModuleDeclaration(
    undefined,
    factory.createIdentifier(GLOBAL_NAMESPACE),
    factory.createModuleBlock([registryNamespace]),
    ts.NodeFlags.Namespace
  );

  return factory.createModuleDeclaration(
    [factory.createModifier(ts.SyntaxKind.DeclareKeyword)],
    factory.createIdentifier('global'),
    factory.createModuleBlock([strapiNamespace]),
    ts.NodeFlags.GlobalAugmentation
  );
};

interface CreateLoggerOptions {
  silent?: boolean;
  debug?: boolean;
  /**
   * Called with each warning, as the console would print it, also when the logger is silent
   */
  onWarning?: (message: string) => void;
}

export const createLogger = (options: CreateLoggerOptions = {}) => {
  const { silent = false, debug = false, onWarning } = options;

  const state = { errors: 0, warning: 0 };

  return {
    get warnings() {
      return state.warning;
    },

    get errors() {
      return state.errors;
    },

    debug(...args: any[]) {
      if (silent || !debug) {
        return;
      }

      console.log(chalk.cyan(`[DEBUG]\t[${new Date().toISOString()}] (Typegen)`), ...args);
    },

    info(...args: any[]) {
      if (silent) {
        return;
      }

      console.info(chalk.blue(`[INFO]\t[${new Date().toISOString()}] (Typegen)`), ...args);
    },

    warn(...args: any[]) {
      state.warning += 1;
      // As the console prints the arguments after the `[WARN]` prefix
      onWarning?.(args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))).join(' '));

      if (silent) {
        return;
      }

      console.warn(chalk.yellow(`[WARN]\t[${new Date().toISOString()}] (Typegen)`), ...args);
    },

    error(...args: any[]) {
      state.errors += 1;

      if (silent) {
        return;
      }

      console.error(chalk.red(`[ERROR]\t[${new Date().toISOString()}] (Typegen)`), ...args);
    },
  };
};

export const timer = () => {
  const state: { start: number | null; end: number | null } = {
    start: null,
    end: null,
  };

  return {
    start() {
      assert(state.start === null, 'The timer has already been started');
      assert(state.end === null, 'The timer has already been ended');

      state.start = Date.now();

      return this;
    },

    end() {
      assert(state.start !== null, 'The timer needs to be started before ending it');
      assert(state.end === null, 'The timer has already been ended');

      state.end = Date.now();

      return this;
    },

    get duration() {
      assert(state.start !== null, 'The timer has not been started');

      return ((state.end ?? Date.now()) - state.start) / 1000;
    },
  };
};

/**
 * Resolve to `true` when the given path exists, `false` otherwise
 */
export const pathExists = async (target: string): Promise<boolean> => {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
};

export type Logger = ReturnType<typeof createLogger>;

/**
 * What each artifact generator returns.
 */
export type GeneratorReport = {
  output: string;
  stats: Record<string, unknown>;
  /**
   * false when formatting failed and the output is written unformatted
   */
  formatted: boolean;
};

/**
 * Options passed to each artifact generator.
 */
export interface GeneratorOptions {
  strapi: any;
  logger: Logger;
  pwd?: string;
  appDir?: string;
  /**
   * Whether the application enables `typescript.strictTypes`. Schema generators then write the
   * global `Strapi.Registries` form instead of the `Public` form.
   */
  strict?: boolean;
  /**
   * Whether the application's tsconfig enables `allowJs`. The generators of application modules then
   * type a JS source without a sibling declaration file from the JS file itself.
   */
  allowJs?: boolean;
}
