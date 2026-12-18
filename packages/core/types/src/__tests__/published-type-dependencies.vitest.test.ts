import fs from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import path from 'node:path';

import semver from 'semver';
import * as ts from 'typescript';
import { describe, expect, test } from 'vitest';

/**
 * The published declarations keep every import of `src`. A consumer type-checking with
 * `skipLibCheck: false` (or a strict package manager such as pnpm) can only resolve those
 * imports when the package that provides their types is a runtime dependency of `@strapi/types`,
 * or an optional peer dependency the app provides (`@types/koa`, so the app's Koa 2 or Koa 3 types
 * are the ones Strapi's types use).
 */

type PackageManifest = {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  engines?: { node?: string };
  types?: string;
  typings?: string;
  exports?: unknown;
};

const packageRoot = path.resolve(__dirname, '../..');
const sourceRoot = path.join(packageRoot, 'src');
const packageRequire = createRequire(path.join(packageRoot, 'package.json'));

const readManifest = (manifestPath: string) =>
  JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as PackageManifest;

const manifest = readManifest(path.join(packageRoot, 'package.json'));
const dependencies = Object.keys(manifest.dependencies ?? {});
const peerDependencies = Object.keys(manifest.peerDependencies ?? {});

const isPublishedSource = (relativePath: string) =>
  relativePath.endsWith('.ts') === true &&
  relativePath.split(path.sep).includes('__tests__') === false;

const toPackageName = (specifier: string) => {
  const segments = specifier.split('/');

  return specifier.startsWith('@') === true ? segments.slice(0, 2).join('/') : segments[0];
};

const isBareSpecifier = (specifier: string) =>
  specifier.startsWith('.') === false && specifier.startsWith('/') === false;

// Node built-in types come from the consumer's own `@types/node`.
const isNodeBuiltin = (specifier: string) =>
  specifier.startsWith('node:') === true || builtinModules.includes(specifier);

const publishedImports = fs
  .readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })
  .filter(isPublishedSource)
  .flatMap((relativePath) => {
    const content = fs.readFileSync(path.join(sourceRoot, relativePath), 'utf8');

    return ts.preProcessFile(content, true, true).importedFiles.map((file) => ({
      relativePath,
      specifier: file.fileName,
    }));
  })
  .filter(
    ({ specifier }) => isBareSpecifier(specifier) === true && isNodeBuiltin(specifier) === false
  )
  .map(({ relativePath, specifier }) => ({ relativePath, packageName: toPackageName(specifier) }))
  .filter(({ packageName }) => packageName !== manifest.name);

const importedPackages = [
  ...new Set(publishedImports.map(({ packageName }) => packageName)),
].sort();

const findInstalledManifest = (packageName: string) => {
  const lookupPaths = packageRequire.resolve.paths(packageName) ?? [];
  const manifestPath = lookupPaths
    .map((lookupPath) => path.join(lookupPath, packageName, 'package.json'))
    .find((candidate) => fs.existsSync(candidate) === true);

  if (manifestPath === undefined) {
    throw new Error(`${packageName} is imported by @strapi/types but is not installed`);
  }

  return { manifest: readManifest(manifestPath), directory: path.dirname(manifestPath) };
};

const shipsOwnTypes = (packageName: string) => {
  const installed = findInstalledManifest(packageName);

  return (
    installed.manifest.types !== undefined ||
    installed.manifest.typings !== undefined ||
    JSON.stringify(installed.manifest.exports ?? {}).includes('"types"') === true ||
    fs.existsSync(path.join(installed.directory, 'index.d.ts')) === true
  );
};

const toTypesPackageName = (packageName: string) =>
  `@types/${packageName.startsWith('@') === true ? packageName.slice(1).replace('/', '__') : packageName}`;

const toTypeProvider = (packageName: string) =>
  shipsOwnTypes(packageName) === true ? packageName : toTypesPackageName(packageName);

/**
 * Imports whose type provider stays a devDependency, so apps see those types as `any`.
 * `@koa/router` 12 ships no types, and `@types/koa__router` depends on `@types/koa: "*"`, which
 * package managers resolve to Koa 3 types next to the Koa 2 types of `@strapi/types`: the router
 * and Strapi middleware types then no longer match. Remove the entry once `@koa/router` ships its
 * own types (the test below fails when it does).
 * Only the declarations used without strict types import `@koa/router`: with strict types,
 * `strapi.server` uses the router types written in `modules/server.ts` (checked below).
 */
const devOnlyTypeImports = ['@koa/router'];

/** The declarations that may use `@koa/router`: `strapi.server` without strict types. */
const koaRouterFile = path.join('modules', 'server.ts');
const koaRouterDeclarations = ['API', 'Server'];

/** The top-level declarations of `relativePath` that reference the default import of `packageName`. */
const findDeclarationsUsingImport = (relativePath: string, packageName: string) => {
  const sourceFile = ts.createSourceFile(
    relativePath,
    fs.readFileSync(path.join(sourceRoot, relativePath), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const importDeclaration = sourceFile.statements
    .filter(ts.isImportDeclaration)
    .find(
      (statement) =>
        ts.isStringLiteral(statement.moduleSpecifier) === true &&
        statement.moduleSpecifier.text === packageName
    );
  const binding = importDeclaration?.importClause?.name?.text;

  if (binding === undefined) {
    throw new Error(`${relativePath} has no default import of ${packageName}`);
  }

  const references = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) === true && node.text === binding) ||
    ts.forEachChild(node, references) === true;

  return sourceFile.statements
    .filter((statement) => statement !== importDeclaration && references(statement) === true)
    .map((statement) =>
      ts.isInterfaceDeclaration(statement) === true ? statement.name.text : '<other>'
    );
};

const typeProviders = importedPackages
  .filter((packageName) => devOnlyTypeImports.includes(packageName) === false)
  .map((packageName) => [packageName, toTypeProvider(packageName)]);

describe('published type dependencies', () => {
  test('finds the packages imported by the published sources', () => {
    expect(importedPackages).toContain('koa');
  });

  test.each(typeProviders)(
    'types imported from %s are provided by a dependency (%s)',
    (_packageName, typeProvider) => {
      expect([...dependencies, ...peerDependencies]).toContain(typeProvider);
    }
  );

  // A required peer would make every app install it; an optional one is only checked against the
  // app's copy. The devDependency is the copy the repo builds and tests against.
  test.each(peerDependencies)('peer dependency %s is optional and installed for dev', (peer) => {
    expect(manifest.peerDependenciesMeta?.[peer]?.optional).toBe(true);
    expect(Object.keys(manifest.devDependencies ?? {})).toContain(peer);
  });

  test('only the declarations of strapi.server without strict types import @koa/router', () => {
    const files = publishedImports
      .filter(({ packageName }) => packageName === '@koa/router')
      .map(({ relativePath }) => relativePath);

    expect(files).toEqual([koaRouterFile]);
    expect(findDeclarationsUsingImport(koaRouterFile, '@koa/router')).toEqual(
      koaRouterDeclarations
    );
  });

  test.each(devOnlyTypeImports)(
    'types imported from %s still have a dev-only provider',
    (packageName) => {
      const typeProvider = toTypeProvider(packageName);

      expect(typeProvider).not.toBe(packageName);
      expect(Object.keys(manifest.devDependencies ?? {})).toContain(typeProvider);
      expect(dependencies).not.toContain(typeProvider);
    }
  );

  // A dependency that needs a newer Node than `@strapi/types` declares breaks installs with
  // `engine-strict`, and ships code that may not run on the Node versions we claim to support.
  test.each(dependencies)('%s supports the Node versions @strapi/types declares', (dependency) => {
    const ownRange = manifest.engines?.node;
    const dependencyRange = findInstalledManifest(dependency).manifest.engines?.node;

    expect(ownRange).toBeDefined();

    if (dependencyRange === undefined) {
      return;
    }

    expect(
      semver.subset(ownRange as string, dependencyRange),
      `${dependency} needs Node ${dependencyRange}, @strapi/types declares ${ownRange}`
    ).toBe(true);
  });
});
