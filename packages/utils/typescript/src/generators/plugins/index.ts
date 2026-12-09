import path from 'node:path';
import * as ts from 'typescript';

import { emitDefinitions } from '../utils';
import { formatGeneratedFile } from '../common/format';
import type { GeneratorOptions } from '../utils';
import { compareCodeUnits } from '../common/compare';

type EnabledPlugin = {
  enabled: boolean;
  pathToPlugin?: string;
  packageInfo?: { name?: string };
  info?: { packageName?: string };
};

/** A module that resolves to one of these declares no types: its contracts are missing. */
const javaScriptExtensions = new Set<string>([
  ts.Extension.Js,
  ts.Extension.Jsx,
  ts.Extension.Mjs,
  ts.Extension.Cjs,
]);

const declarationExtensions = new Set<string>([
  ts.Extension.Dts,
  ts.Extension.Dmts,
  ts.Extension.Dcts,
]);

const realpath = (filename: string) => ts.sys.realpath?.(filename) ?? path.resolve(filename);

const readCompilerOptions = (appDir: string): ts.CompilerOptions => {
  const configPath = path.join(appDir, 'tsconfig.json');
  if (ts.sys.fileExists(configPath) === false) {
    return { module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10 };
  }

  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  }

  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    appDir,
    undefined,
    configPath
  );
  // Generation may run before any input files exist. Invalid compiler options still matter.
  const errors = parsed.errors.filter((error) => error.code !== 18002 && error.code !== 18003);
  if (errors.length > 0) {
    throw new Error(
      errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n')
    );
  }

  return parsed.options;
};

const resolveModule = (
  specifier: string,
  containingFile: string,
  compilerOptions: ts.CompilerOptions
): ts.ResolvedModuleFull | undefined => {
  const mode = ts.getImpliedNodeFormatForFile(containingFile, undefined, ts.sys, compilerOptions);

  return ts.resolveModuleName(
    specifier,
    containingFile,
    compilerOptions,
    ts.sys,
    undefined,
    undefined,
    mode
  ).resolvedModule;
};

const resolveDeclaration = (
  specifier: string,
  containingFile: string,
  compilerOptions: ts.CompilerOptions,
  pluginDirectory: string
): string | undefined => {
  const resolved = resolveModule(specifier, containingFile, compilerOptions);

  if (resolved === undefined || declarationExtensions.has(resolved.extension) === false) {
    return undefined;
  }

  const filename = path.resolve(resolved.resolvedFileName);
  const relative = path.relative(realpath(pluginDirectory), realpath(filename));
  // An alias or a same-named package elsewhere must not import another plugin's contract.
  if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return undefined;
  }

  return filename;
};

const packageNameOf = (specifier: string) => {
  const segments = specifier.split('/');
  return (specifier.startsWith('@') ? segments.slice(0, 2) : segments.slice(0, 1)).join('/');
};

/**
 * Names of the packages `@strapi/strapi/strict-types` already loads. Their store path under a
 * strict package manager layout is machine-local, so they must not be imported again.
 */
const readBundledPackages = (
  containingFile: string,
  compilerOptionsList: ts.CompilerOptions[]
): Set<string> => {
  for (const compilerOptions of compilerOptionsList) {
    const mode = ts.getImpliedNodeFormatForFile(containingFile, undefined, ts.sys, compilerOptions);
    const resolved = ts.resolveModuleName(
      '@strapi/strapi/strict-types',
      containingFile,
      compilerOptions,
      ts.sys,
      undefined,
      undefined,
      mode
    ).resolvedModule;
    if (resolved === undefined) {
      continue;
    }

    const contents = ts.sys.readFile(resolved.resolvedFileName);
    if (contents === undefined) {
      continue;
    }

    const { typeReferenceDirectives } = ts.preProcessFile(contents, false);
    return new Set(typeReferenceDirectives.map(({ fileName }) => packageNameOf(fileName)));
  }

  return new Set();
};

const augmentsSettings = (node: ts.Node, namespaces: string[] = []): boolean => {
  const currentNamespaces = ts.isModuleDeclaration(node)
    ? [...namespaces, node.name.text]
    : namespaces;
  if (
    ts.isInterfaceDeclaration(node) &&
    node.name.text === 'Settings' &&
    currentNamespaces.slice(-2).join('.') === 'Strapi.Registries'
  ) {
    return true;
  }
  return ts.forEachChild(node, (child) => augmentsSettings(child, currentNamespaces)) === true;
};

/** Why one declaration file opts its consumers in to strict types, if it does. */
const readFileStrictOptIn = (
  declaration: string,
  contents: string,
  references: ts.FileReference[]
): string | undefined => {
  if (references.some(({ fileName }) => fileName === '@strapi/strapi/strict-types') === true) {
    return 'imports @strapi/strapi/strict-types';
  }

  const source = ts.createSourceFile(declaration, contents, ts.ScriptTarget.Latest);
  return augmentsSettings(source) === true ? 'augments Strapi.Registries.Settings' : undefined;
};

type UnresolvedImports = {
  /** Declaration file, as the application resolves it */
  declaration: string;
  /** Its relative imports that the application cannot resolve, in source order */
  specifiers: string[];
};

type DeclarationInspection = {
  /** Why the declaration opts its consumers in to strict types, if it does */
  strictOptIn: string | undefined;
  /**
   * The declarations whose relative imports do not resolve: the contracts those modules declare
   * are missing, and their lookups read as `unknown`. A plugin built with
   * `@strapi/sdk-plugin` 6.0.1 publishes only its entry declaration, for example.
   */
  unresolved: UnresolvedImports[];
};

const isRelative = (specifier: string) =>
  specifier.startsWith('./') === true || specifier.startsWith('../') === true;

/**
 * Reads a plugin's server declaration: the entry file, and the declarations inside the plugin that
 * it imports or re-exports by a relative path, such as `export * from './types'`. Declarations of
 * other packages are not read. Plugin type generation runs only with strict types on, so a
 * strict-off application is never warned.
 *
 * Returns why the declaration opts its consumers in to strict types, if it does, and the relative
 * imports the application cannot resolve.
 */
const inspectDeclaration = (
  entry: string,
  compilerOptions: ts.CompilerOptions,
  pluginDirectory: string
): DeclarationInspection => {
  const pending = [entry];
  const visited = new Set<string>();
  let strictOptIn: string | undefined;
  const unresolved: UnresolvedImports[] = [];

  for (let declaration = pending.pop(); declaration !== undefined; declaration = pending.pop()) {
    const identity = realpath(declaration);
    if (visited.has(identity) === true) {
      continue;
    }
    visited.add(identity);

    const contents = ts.sys.readFile(declaration);
    if (contents === undefined) {
      continue;
    }

    const { importedFiles, typeReferenceDirectives } = ts.preProcessFile(contents, true);
    const reason = readFileStrictOptIn(declaration, contents, [
      ...importedFiles,
      ...typeReferenceDirectives,
    ]);
    if (reason !== undefined && strictOptIn === undefined) {
      const relative = path.relative(pluginDirectory, declaration).split(path.sep).join('/');
      strictOptIn = declaration === entry ? reason : `${reason} (in ${relative})`;
    }

    const missing: string[] = [];
    for (const { fileName } of importedFiles.filter((file) => isRelative(file.fileName))) {
      const resolved = resolveModule(fileName, declaration, compilerOptions);
      // With allowJs, an import resolves to the JavaScript file when its declaration is missing.
      if (resolved === undefined || javaScriptExtensions.has(resolved.extension) === true) {
        missing.push(fileName);
        continue;
      }
      const imported = resolveDeclaration(fileName, declaration, compilerOptions, pluginDirectory);
      if (imported !== undefined) {
        pending.push(imported);
      }
    }
    if (missing.length > 0) {
      unresolved.push({ declaration, specifiers: [...new Set(missing)] });
    }
  }

  return { strictOptIn, unresolved };
};

const relativeImport = (filename: string, containingFile: string) => {
  const relative = path.relative(path.dirname(containingFile), filename).split(path.sep).join('/');
  return relative.startsWith('../') ? relative : `./${relative}`;
};

type ResolutionContext = {
  options: GeneratorOptions;
  containingFile: string;
  compilerOptions: ts.CompilerOptions;
  modernOptions: ts.CompilerOptions;
  dependencies: Record<string, unknown>;
  bundledPackages: Set<string>;
};

type PluginImport = { declaration: string; specifier: string };

/** The first candidate that resolves to a declaration inside the plugin directory, if any. */
const findDeclaration = (
  candidates: string[],
  containingFile: string,
  compilerOptions: ts.CompilerOptions,
  pluginDirectory: string
): PluginImport | undefined => {
  for (const candidate of candidates) {
    const declaration = resolveDeclaration(
      candidate,
      containingFile,
      compilerOptions,
      pluginDirectory
    );
    if (declaration !== undefined) {
      return { declaration, specifier: candidate };
    }
  }

  return undefined;
};

/** Finds a server declaration the app's resolver cannot reach through a package specifier. */
const findFallbackDeclaration = (
  plugin: EnabledPlugin,
  candidates: string[],
  pluginDirectory: string,
  context: ResolutionContext
): string | undefined => {
  const { containingFile, compilerOptions, modernOptions } = context;

  // Legacy Node resolution ignores package exports. Resolve only the server export with
  // modern resolution, then reference its declaration directly using the app's resolver.
  const exported = findDeclaration(candidates, containingFile, modernOptions, pluginDirectory);
  if (exported !== undefined) {
    return exported.declaration;
  }

  // Configured local plugins may have no node_modules entry. Package self-references
  // still resolve their server exports from inside the plugin directory.
  if (plugin.packageInfo?.name !== undefined) {
    const selfReference = resolveDeclaration(
      `${plugin.packageInfo.name}/strapi-server`,
      path.join(pluginDirectory, 'package.json'),
      modernOptions,
      pluginDirectory
    );
    if (selfReference !== undefined) {
      return selfReference;
    }
  }

  return resolveDeclaration(
    path.join(pluginDirectory, 'strapi-server'),
    containingFile,
    compilerOptions,
    pluginDirectory
  );
};

/** Resolves a plugin's server declaration and the specifier the generated file imports it by. */
const resolvePluginImport = (
  plugin: EnabledPlugin,
  pluginDirectory: string,
  context: ResolutionContext
): PluginImport | undefined => {
  const { containingFile, compilerOptions, dependencies } = context;
  const packageNames = new Set([
    plugin.packageInfo?.name,
    plugin.info?.packageName,
    ...Object.keys(dependencies),
  ]);
  const candidates = [...packageNames]
    .filter((packageName): packageName is string => typeof packageName === 'string')
    .sort(compareCodeUnits)
    .map((packageName) => `${packageName}/strapi-server`);

  const direct = findDeclaration(candidates, containingFile, compilerOptions, pluginDirectory);
  if (direct !== undefined) {
    return direct;
  }

  const declaration = findFallbackDeclaration(plugin, candidates, pluginDirectory, context);
  if (declaration === undefined) {
    return undefined;
  }

  const relative = relativeImport(declaration, containingFile);
  return resolveDeclaration(relative, containingFile, compilerOptions, pluginDirectory) ===
    declaration
    ? { declaration, specifier: relative }
    : undefined;
};

/** The import of an enabled plugin's server declaration, unless the plugin is not imported. */
const importPlugin = (
  name: string,
  plugin: EnabledPlugin,
  context: ResolutionContext
): PluginImport | undefined => {
  const { options, bundledPackages } = context;
  if (
    plugin.enabled !== true ||
    Object.hasOwn(options.strapi.plugins, name) === false ||
    plugin.pathToPlugin === undefined ||
    ts.sys.directoryExists(plugin.pathToPlugin) === false
  ) {
    return undefined;
  }

  const pluginPackageName = plugin.packageInfo?.name ?? plugin.info?.packageName;
  if (pluginPackageName !== undefined && bundledPackages.has(pluginPackageName) === true) {
    options.logger.debug(`Skipping ${name}: @strapi/strapi/strict-types loads its contracts.`);
    return undefined;
  }

  return resolvePluginImport(plugin, path.resolve(plugin.pathToPlugin), context);
};

/** `<declaration> imports <specifiers>` for each declaration, the paths relative to the app. */
const formatUnresolvedImports = (unresolved: UnresolvedImports[], appDir: string) =>
  unresolved
    .map(({ declaration, specifiers }) => ({
      declaration: path.relative(appDir, declaration).split(path.sep).join('/'),
      specifiers,
    }))
    .sort((a, b) => compareCodeUnits(a.declaration, b.declaration))
    .map(({ declaration, specifiers }) => `${declaration} imports ${specifiers.join(', ')}`)
    .join('; ');

/** Imports the server declarations of enabled, loaded plugins without enabling strict typing. */
export const generatePluginDefinitions = async (options: GeneratorOptions) => {
  const { strapi } = options;
  const appDir = options.appDir ?? process.cwd();
  const containingFile = path.join(options.pwd ?? appDir, 'plugins.d.ts');
  // Preserve the installed path in generated imports, including workspace and pnpm links.
  // Canonical paths are used only to identify the plugin and deduplicate declarations.
  const compilerOptions = { ...readCompilerOptions(appDir), preserveSymlinks: true };
  const modernOptions = {
    ...compilerOptions,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  };
  const enabledPlugins: Record<string, EnabledPlugin> = strapi.config.get('enabledPlugins', {});
  const dependencies: Record<string, unknown> = strapi.config.get('info.dependencies', {});
  const importsByDeclaration = new Map<string, string>();
  const bundledPackages = readBundledPackages(containingFile, [compilerOptions, modernOptions]);
  const context: ResolutionContext = {
    options,
    containingFile,
    compilerOptions,
    modernOptions,
    dependencies,
    bundledPackages,
  };

  for (const [name, plugin] of Object.entries(enabledPlugins).sort(([a], [b]) =>
    compareCodeUnits(a, b)
  )) {
    const pluginImport = importPlugin(name, plugin, context);
    if (pluginImport === undefined) {
      continue;
    }

    const { declaration, specifier } = pluginImport;
    const { strictOptIn, unresolved } =
      plugin.pathToPlugin === undefined
        ? { strictOptIn: undefined, unresolved: [] }
        : inspectDeclaration(declaration, compilerOptions, path.resolve(plugin.pathToPlugin));
    if (strictOptIn !== undefined) {
      options.logger.warn(
        `The server declaration of ${name} ${strictOptIn}, which turns strict types on for every application that installs it. Report it to the plugin author.`
      );
    }
    if (unresolved.length > 0) {
      options.logger.warn(
        `The server declaration of ${name} imports modules that do not resolve, so the contracts they declare are missing and their lookups read as \`unknown\`: ${formatUnresolvedImports(unresolved, appDir)}. Report it to the plugin author.`
      );
    }

    const identity = realpath(declaration);
    const previous = importsByDeclaration.get(identity);
    if (previous === undefined || specifier < previous) {
      importsByDeclaration.set(identity, specifier);
    }
  }

  const imports = [...importsByDeclaration.values()].sort(compareCodeUnits);
  options.logger.debug(`Found ${imports.length} plugin server declarations.`);

  const definitions = imports.map((specifier) =>
    ts.factory.createImportDeclaration(
      undefined,
      ts.factory.createImportClause(true, undefined, ts.factory.createNamedImports([])),
      ts.factory.createStringLiteral(specifier, true),
      undefined
    )
  );
  const output = imports.length === 0 ? 'export {};\n' : emitDefinitions(definitions);

  const formattedFile = await formatGeneratedFile(output, {
    filePath: containingFile,
    appDir,
    logger: options.logger,
  });

  return { ...formattedFile, stats: { plugins: imports.length } };
};
