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
 * or an optional peer dependency the app provides.
 *
 * Per RFC 1 (Strapi-owned HTTP contracts), `@strapi/types` must have zero imports from
 * `koa`, `@koa/router`, `@koa/cors`, `koa-body`, or `hono`.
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

const importedPackages = [
  ...new Set(
    fs
      .readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })
      .filter(isPublishedSource)
      .flatMap((relativePath) => {
        const content = fs.readFileSync(path.join(sourceRoot, relativePath), 'utf8');

        return ts.preProcessFile(content, true, true).importedFiles.map((file) => file.fileName);
      })
      .filter(
        (specifier) => isBareSpecifier(specifier) === true && isNodeBuiltin(specifier) === false
      )
      .map(toPackageName)
      .filter((packageName) => packageName !== manifest.name)
  ),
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

const typeProviders = importedPackages.map((packageName) => [
  packageName,
  toTypeProvider(packageName),
]);

const forbiddenHttpPackages = ['koa', '@koa/router', '@koa/cors', 'koa-body', 'hono'];

describe('published type dependencies', () => {
  test('does not import any HTTP framework packages (koa, @koa/router, hono)', () => {
    for (const forbidden of forbiddenHttpPackages) {
      expect(importedPackages).not.toContain(forbidden);
      expect(dependencies).not.toContain(forbidden);
    }
  });

  test('modules/http.ts has zero Node built-in or HTTP framework imports', () => {
    const httpSource = fs.readFileSync(path.join(sourceRoot, 'modules/http.ts'), 'utf8');
    const httpImports = ts
      .preProcessFile(httpSource, true, true)
      .importedFiles.map((file) => file.fileName);

    for (const specifier of httpImports) {
      expect(isNodeBuiltin(specifier)).toBe(false);
      if (isBareSpecifier(specifier)) {
        const packageName = toPackageName(specifier);
        expect(forbiddenHttpPackages).not.toContain(packageName);
      }
    }
  });

  test.each(typeProviders)(
    'types imported from %s are provided by a dependency (%s)',
    (_packageName, typeProvider) => {
      expect([...dependencies, ...peerDependencies]).toContain(typeProvider);
    }
  );

  // A required peer would make every app install it; an optional one is only checked against the
  // app's copy. The devDependency is the copy the repo builds and tests against.
  test('any peer dependencies are optional and installed for dev', () => {
    for (const peer of peerDependencies) {
      expect(manifest.peerDependenciesMeta?.[peer]?.optional).toBe(true);
      expect(Object.keys(manifest.devDependencies ?? {})).toContain(peer);
    }
  });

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
