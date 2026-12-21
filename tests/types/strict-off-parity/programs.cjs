'use strict';

// TypeScript programs over the declarations of the head checkout and of a baseline folder
// (base.cjs). In-memory root files, no `Settings.strict`: every type resolves its strict-off side.
//
// Resolution: a baseline file resolves relative imports and the workspaces the baseline built
// (`@strapi/types`, `@strapi/core`, `@strapi/strapi` and their workspace dependencies) in the
// baseline; every other package, third-party ones and `@strapi/*` packages published outside the
// monorepo (`@strapi/design-system`), resolves from the head checkout. A dependency update then
// never reads as a change of Strapi's types.

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const { SURFACE, repository, builtWorkspaces } = require('./base.cjs');

const compilerOptions = {
  noEmit: true,
  strict: true,
  skipLibCheck: true,
  esModuleInterop: true,
  types: [],
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS,
  moduleResolution: ts.ModuleResolutionKind.Node10,
};

const headAnchor = path.join(repository, 'package.json');

// The package name of a bare specifier: `@scope/name` or `name`.
const packageName = (specifier) =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

/**
 * A program over `files` (a map of absolute file name to text, written nowhere) and the
 * declarations they import. `baseline` is the real path of a baseline folder, or `undefined` for a
 * program over the head checkout only. `programOptions` replaces the compiler options of the checks.
 */
function createProgram(files, baseline, programOptions = compilerOptions) {
  const host = ts.createCompilerHost(programOptions);
  const { fileExists, readFile, getSourceFile } = host;
  // The head checkout can be its own baseline: then no file is told apart.
  const isBaseline = (file) =>
    baseline !== undefined && baseline !== repository && file.startsWith(baseline + path.sep);
  const baselinePackages = new Set(
    baseline === undefined ? [] : builtWorkspaces(baseline).map(({ name }) => name)
  );

  host.fileExists = (file) => files.has(file) || fileExists(file);
  host.readFile = (file) => (files.has(file) ? files.get(file) : readFile(file));
  host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
    files.has(file)
      ? ts.createSourceFile(file, files.get(file), languageVersion, true)
      : getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);

  host.resolveModuleNameLiterals = (literals, containingFile, redirected, options) =>
    literals.map(({ text }) => {
      const fromHead =
        isBaseline(containingFile) &&
        text.startsWith('.') === false &&
        baselinePackages.has(packageName(text)) === false;
      const result = ts.resolveModuleName(
        text,
        fromHead ? headAnchor : containingFile,
        options,
        host,
        undefined,
        redirected
      );
      const resolved = result.resolvedModule;

      // Head and baseline hold the same package names and versions: TypeScript would redirect the
      // baseline's files to the head's ("package deduplication") and compare head with head.
      if (resolved !== undefined && isBaseline(resolved.resolvedFileName)) {
        return { ...result, resolvedModule: { ...resolved, packageId: undefined } };
      }

      return result;
    });

  host.resolveTypeReferenceDirectiveReferences = (
    references,
    containingFile,
    redirected,
    options
  ) =>
    references.map((reference) => {
      const name = typeof reference === 'string' ? reference : reference.fileName.toLowerCase();

      return ts.resolveTypeReferenceDirective(
        name,
        isBaseline(containingFile) ? headAnchor : containingFile,
        options,
        host,
        redirected
      );
    });

  return ts.createProgram({ rootNames: [...files.keys()], options: programOptions, host });
}

// The entry declaration of a surface package in a checkout or baseline folder.
function entryOf(checkout, name) {
  const { directory } = SURFACE.find((surface) => surface.name === name);
  const entry = path.join(checkout, directory, 'dist/index.d.ts');

  if (fs.existsSync(entry) === false) {
    throw new Error(`Missing ${entry}: build the packages first.`);
  }

  return entry.slice(0, -'.d.ts'.length);
}

module.exports = { ts, createProgram, entryOf };
