'use strict';

// Shared helpers of the consumer program tests (consumer.test.cjs, program-shape.test.cjs). They
// read emitted declarations and real package manifests, so build the packages first.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const repository = path.resolve(__dirname, '../../..');
const fixture = (name) => path.join(__dirname, 'fixtures', name);
const providers = [
  'packages/plugins/i18n',
  'packages/plugins/sentry',
  'packages/plugins/graphql',
  'packages/plugins/documentation',
  'packages/core/admin',
  'packages/core/content-manager',
  'packages/core/content-releases',
  'packages/core/content-type-builder',
  'packages/core/email',
  'packages/core/review-workflows',
  'packages/core/upload',
];
const strictPackages = [
  ...providers,
  'packages/core/types',
  'packages/core/core',
  'packages/core/strapi',
];
const resolutions = {
  Bundler: { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext },
  Node: { moduleResolution: ts.ModuleResolutionKind.Node10, module: ts.ModuleKind.CommonJS },
  NodeNext: { moduleResolution: ts.ModuleResolutionKind.NodeNext, module: ts.ModuleKind.NodeNext },
};
const baseOptions = {
  noEmit: true,
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  esModuleInterop: true,
  resolveJsonModule: true,
  // Match generated applications. Contract fixtures still check every lookup and expected error.
  skipLibCheck: true,
  types: [],
  target: ts.ScriptTarget.ES2022,
};

// The compiler options of a generated application (its tsconfig), for the programs that compile
// application code: the strict-off parity fixtures above all.
const applicationOptions = {
  noEmit: true,
  module: ts.ModuleKind.CommonJS,
  moduleResolution: ts.ModuleResolutionKind.Node10,
  lib: ['lib.es2020.d.ts'],
  target: ts.ScriptTarget.ES2019,
  strict: false,
  skipLibCheck: true,
  esModuleInterop: true,
  resolveJsonModule: true,
  noImplicitThis: true,
  types: [],
};

function permutations(values) {
  if (values.length === 0) return [[]];
  return values.flatMap((value, index) =>
    permutations(values.filter((_, other) => index !== other)).map((rest) => [value, ...rest])
  );
}

// Type generation writes `Public` schemas with the switch off, and global plus `Public` schemas with
// it on.
const generatedSchemas = (strict) => (strict ? 'generated-strict.d.ts' : 'generated.d.ts');
const orders = (strict, schemas = [generatedSchemas(strict)]) =>
  permutations([...schemas, 'i18n.d.ts', 'sentry.d.ts', 'overrides.d.ts']);

function declarations(directory) {
  assert.ok(fs.existsSync(directory), `Missing ${directory}. Build the packages before this test.`);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) return declarations(filename);
    return filename.endsWith('.d.ts') ? [filename] : [];
  });
}

function readManifest(directory) {
  return JSON.parse(fs.readFileSync(path.join(repository, directory, 'package.json'), 'utf8'));
}

function assertNoStrictSettings(node, source, namespaces = []) {
  const currentNamespaces = ts.isModuleDeclaration(node)
    ? [...namespaces, node.name.text]
    : namespaces;
  if (
    ts.isInterfaceDeclaration(node) &&
    node.name.text === 'Settings' &&
    currentNamespaces.slice(-2).join('.') === 'Strapi.Registries'
  ) {
    assert.equal(
      node.members.some((member) => member.name?.getText(source) === 'strict'),
      false,
      `Settings.strict leaked through ${source.fileName}`
    );
  }
  ts.forEachChild(node, (child) => assertNoStrictSettings(child, source, currentNamespaces));
}

function diagnostics(program) {
  return ts.getPreEmitDiagnostics(program);
}

function assertClean(program, description) {
  const errors = diagnostics(program);
  assert.equal(
    errors.length,
    0,
    `${description}\n${ts.formatDiagnosticsWithColorAndContext(errors, {
      getCanonicalFileName: (filename) => filename,
      getCurrentDirectory: () => repository,
      getNewLine: () => '\n',
    })}`
  );
}

// The full text of an exported type alias of a fixture, as the program's checker resolves it.
function exportedType(program, name, alias) {
  const source = program.getSourceFile(fixture(name));
  assert.ok(source !== undefined, `${name} is not in the program`);
  const declaration = source.statements.find(
    (statement) => ts.isTypeAliasDeclaration(statement) && statement.name.text === alias
  );
  assert.ok(declaration !== undefined, `${name} does not declare ${alias}`);
  const checker = program.getTypeChecker();
  return checker.typeToString(
    checker.getTypeAtLocation(declaration.name),
    undefined,
    // TypeScript combines format flags as a bit mask.
    // eslint-disable-next-line no-bitwise
    ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias
  );
}

// Parse dependency declarations once per resolver. Every check gets a fresh program and checker.
function compiler(options) {
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile;
  const files = new Map();
  host.getSourceFile = (filename, languageVersion, onError, shouldCreateNewSourceFile) => {
    if (shouldCreateNewSourceFile || !files.has(filename)) {
      files.set(filename, getSourceFile(filename, languageVersion, onError));
    }
    return files.get(filename);
  };
  return (names, overrides = {}) =>
    ts.createProgram({
      rootNames: names.map((name) => (path.isAbsolute(name) ? name : fixture(name))),
      options: { ...options, ...overrides },
      host,
    });
}

// Workspace package directories by package name.
function workspaceDirectories() {
  return new Map(
    ['packages/core', 'packages/plugins', 'packages/utils', 'packages/cli'].flatMap((parent) =>
      fs
        .readdirSync(path.join(repository, parent))
        .map((name) => path.join(repository, parent, name))
        .filter((directory) => fs.existsSync(path.join(directory, 'package.json')))
        .map((directory) => [readManifest(path.relative(repository, directory)).name, directory])
    )
  );
}

// Workspace packages @strapi/strapi bundles, and @strapi/strapi itself.
function bundledWorkspaces() {
  const workspaces = workspaceDirectories();
  return [
    '@strapi/strapi',
    ...Object.keys(readManifest('packages/core/strapi').dependencies),
  ].flatMap((name) => (workspaces.has(name) ? [[name, workspaces.get(name)]] : []));
}

// Whether a declaration file augments the registry `Strapi.Registries.<registry>`.
function augmentsRegistry(node, registry, namespaces = []) {
  const currentNamespaces = ts.isModuleDeclaration(node)
    ? [...namespaces, node.name.text]
    : namespaces;
  if (
    ts.isInterfaceDeclaration(node) &&
    node.name.text === registry &&
    currentNamespaces.slice(-2).join('.') === 'Strapi.Registries'
  ) {
    return true;
  }
  return (
    ts.forEachChild(node, (child) => augmentsRegistry(child, registry, currentNamespaces)) === true
  );
}

// The member names of the `Strapi.Registries.<registry>` interfaces a declaration file declares, or
// `null` when it declares none. The callback returns `undefined`: `ts.forEachChild` stops at the
// first truthy result, so returning the accumulator would visit the first child only.
function registryMembers(source, registry) {
  let members = null;
  const visit = (node, namespaces) => {
    const currentNamespaces = ts.isModuleDeclaration(node)
      ? [...namespaces, node.name.text]
      : namespaces;
    if (
      ts.isInterfaceDeclaration(node) &&
      node.name.text === registry &&
      currentNamespaces.slice(-2).join('.') === 'Strapi.Registries'
    ) {
      members = [
        ...(members ?? []),
        ...node.members.map((member) => member.name?.getText(source) ?? ''),
      ];
    }
    ts.forEachChild(node, (child) => {
      visit(child, currentNamespaces);
    });
  };
  visit(source, []);
  return members;
}

// Source files of a workspace package that register contracts, tests excluded.
function registersContracts(directory) {
  const visit = (current) =>
    fs.readdirSync(current, { withFileTypes: true }).some((entry) => {
      const filename = path.join(current, entry.name);
      if (entry.isDirectory()) {
        return ['node_modules', 'dist', '__tests__', 'tests'].includes(entry.name) === false
          ? visit(filename)
          : false;
      }
      return (
        /\.tsx?$/.test(entry.name) &&
        /interface (?:Package(?:Services|Controllers|Policies|Middlewares|Configs|ContentTypeSchemas)|Hooks)\b/.test(
          fs.readFileSync(filename, 'utf8')
        )
      );
    });
  return ['src', 'server'].some(
    (name) => fs.existsSync(path.join(directory, name)) && visit(path.join(directory, name))
  );
}

// Generate `services.ts` and `controllers.ts` for `app/src/api` (or `api`), as an application
// with strict types does, for the given registered UIDs.
async function generateContracts(appDir, registered, api = fixture('app/src/api')) {
  const { generators } = require('@strapi/typescript-utils');
  const strapi = {
    dirs: { app: { api } },
    services: Object.fromEntries(registered.services.map((uid) => [uid, {}])),
    controllers: Object.fromEntries((registered.controllers ?? []).map((uid) => [uid, {}])),
  };
  await generators.generate({
    strapi,
    pwd: appDir,
    artifacts: { services: true, controllers: true },
    logger: { silent: true },
  });
  const files = ['services', 'controllers'].map((name) =>
    path.join(appDir, `types/generated/${name}.ts`)
  );
  return {
    files,
    services: fs.readFileSync(files[0], 'utf8'),
    controllers: fs.readFileSync(files[1], 'utf8'),
  };
}

// Type generation writes the license scope of an application with strict types into `strict.d.ts`,
// from `typescript.licensedFeatures`. A program without it, such as a plugin or an application
// that opts in by hand, keeps the unknown scope. Each fixture checks, in one scope, the gated
// contracts of `licensed-provider.d.ts` and the licensed attributes that review workflows and the
// provider add to the generated schemas of `licensed-schemas.d.ts`; each bundled fixture checks
// those of the packages bundled with `@strapi/strapi` (review workflows, content releases, content
// history).
const licensedFiles = ['licensed-provider.d.ts', 'licensed-schemas.d.ts'];
const licenseScopes = [
  { scope: 'unknown', fixture: 'licensed-unknown.ts', bundled: 'licensed-bundled-unknown.ts' },
  {
    scope: 'no licensedFeatures',
    licensedFeatures: undefined,
    fixture: 'licensed-none.ts',
    bundled: 'licensed-bundled-none.ts',
  },
  {
    scope: "licensedFeatures: ['review-workflows']",
    licensedFeatures: ['review-workflows'],
    fixture: 'licensed-review-workflows.ts',
    bundled: 'licensed-bundled-review-workflows.ts',
  },
  {
    scope: "licensedFeatures: ['licensed']",
    licensedFeatures: ['licensed'],
    fixture: 'licensed-only.ts',
    // No bundled package gates a contract on `'licensed'` alone.
    bundled: 'licensed-bundled-none.ts',
  },
  {
    scope: "licensedFeatures: ['audit-logs']",
    licensedFeatures: ['audit-logs'],
    fixture: 'licensed-audit-logs.ts',
    // Only the admin gates a contract on `audit-logs`: its fixture checks it.
    bundled: 'licensed-bundled-none.ts',
  },
];

// The files that set the scope of a program: the generated `strict.d.ts`, or a hand opt-in for the
// unknown scope. Generated in `appDir`.
async function licenseScopeFiles(appDir, scope) {
  if (Object.hasOwn(scope, 'licensedFeatures') === false) return ['strapi-strict.d.ts'];
  const { generators } = require('@strapi/typescript-utils');
  const typescript =
    scope.licensedFeatures === undefined ? {} : { licensedFeatures: scope.licensedFeatures };
  await generators.generate({
    strapi: {
      config: {
        get(name, fallback) {
          const [namespace, key] = name.split('.');
          return namespace === 'typescript' && Object.hasOwn(typescript, key)
            ? typescript[key]
            : fallback;
        },
      },
    },
    pwd: appDir,
    artifacts: { strict: true },
    logger: { silent: true },
  });
  return [path.join(appDir, 'types/generated/strict.d.ts')];
}

// Runs `check` with the scope files of every license scope, then removes the generated files.
async function withLicenseScopes(check) {
  const appDirs = [];
  try {
    const scopes = [];
    for (const scope of licenseScopes) {
      const appDir = fs.mkdtempSync(path.join(__dirname, '.generated-'));
      appDirs.push(appDir);
      scopes.push({ ...scope, files: await licenseScopeFiles(appDir, scope) });
    }
    check(scopes);
  } finally {
    for (const appDir of appDirs) fs.rmSync(appDir, { recursive: true, force: true });
  }
}

// Plain fixtures: a fixture whose first line is `// @program <files>` compiles clean after these
// files (none: alone), in every resolution. With strict types (`settings.d.ts` or
// `strapi-strict.d.ts` among them), it also compiles with `noPropertyAccessFromIndexSignature`.
function plainFixtures() {
  return fs
    .readdirSync(path.join(__dirname, 'fixtures'))
    .filter((name) => name.endsWith('.ts') && name.endsWith('.d.ts') === false)
    .sort()
    .flatMap((name) => {
      const [first] = fs.readFileSync(fixture(name), 'utf8').split('\n', 1);
      const match = /^\/\/ @program(?: (.*))?$/.exec(first);

      if (match === null) return [];

      const files = (match[1] ?? '').split(' ').filter((file) => file !== '');

      return [
        {
          name,
          files,
          strict: files.some((file) => ['settings.d.ts', 'strapi-strict.d.ts'].includes(file)),
        },
      ];
    });
}

// The programs of the strict-off parity fixtures (`parity-<surface>.ts`), as `{ strict, names }`:
// with the `strict` compiler option off, then on. `*.isolated.ts` fixtures augment registries that
// affect every file, so each gets its own program. Fixtures starting with
// `// @parity-settings: strict` expect diagnostics that only the `strict` option reports.
function parityPrograms(directory = path.join(__dirname, 'fixtures')) {
  const fixtures = fs
    .readdirSync(directory)
    .filter((name) => name.startsWith('parity-') && name.endsWith('.ts'))
    .sort();
  const needsStrict = (name) =>
    fs.readFileSync(path.join(directory, name), 'utf8').startsWith('// @parity-settings: strict');

  return [false, true].flatMap((strict) => {
    const compiled = fixtures.filter((name) => strict === true || needsStrict(name) === false);
    const shared = compiled.filter((name) => name.endsWith('.isolated.ts') === false);
    const isolated = compiled.filter((name) => name.endsWith('.isolated.ts'));

    return [shared, ...isolated.map((name) => [name])].map((names) => ({ strict, names }));
  });
}

module.exports = {
  repository,
  fixture,
  providers,
  strictPackages,
  resolutions,
  baseOptions,
  applicationOptions,
  parityPrograms,
  permutations,
  generatedSchemas,
  orders,
  declarations,
  readManifest,
  assertNoStrictSettings,
  diagnostics,
  assertClean,
  exportedType,
  compiler,
  workspaceDirectories,
  bundledWorkspaces,
  augmentsRegistry,
  registryMembers,
  registersContracts,
  generateContracts,
  licensedFiles,
  licenseScopes,
  licenseScopeFiles,
  withLicenseScopes,
  plainFixtures,
};
