'use strict';

// Strict-off parity: with `typescript.strictTypes` off, type generation and the types an application
// sees must equal the baseline: the branch's merge base with develop.
//
// For each checkout, the fixture application (`./app`, no `typescript.strictTypes`) is copied to a
// temporary directory whose `node_modules` links to the checkout's own, then:
//   1. `strapi ts:generate-types` runs with that checkout's CLI, and `types/generated/*` is kept;
//   2. the application is type checked with that checkout's TypeScript, and its diagnostics are kept;
//   3. every type exported by `app/probes/surface-core.ts` (`@strapi/strapi` and `@strapi/types`)
//      is printed to `surface-core.txt`, with every Strapi-declared type it reaches (members,
//      signatures, union members, type arguments). `app/probes/surface-providers.ts` (the server
//      entries of other packages) is printed the same way to `surface-providers.txt`, without the
//      types `surface-core.txt` already prints;
//   4. `app/equivalence` (types that print differently but are mutually assignable) is type checked
//      in its own program.
// The outputs of both checkouts are diffed. Exit code 0 when they are equal and the head checkout's
// diagnostics and equivalence programs are empty, 1 otherwise, except for `surface-providers.txt`:
// provider types may only widen, so its diff is printed for review and never fails. Build the head
// checkout first.
//
// Usage: node tests-next/types/strict-off-parity/run.cjs [--build-base] [--base-ref <ref>]
//          [--base-dir <dir>] [--out <dir>] [--keep]
// The default, run by CI (`yarn test:types:strict-off`): the baseline is `git merge-base <ref> HEAD`
// (`--base-ref`, default `origin/develop`), extracted with `git archive` and built in `<dir>`
// (`--base-dir`, default a folder per commit in the system temporary directory, outside the
// repository). `--build-base` extracts, installs and builds it when `<dir>` does not hold it yet;
// without it, a missing build fails with the command to run. When HEAD is the merge base itself,
// the head checkout is its own baseline.
//
// Usage: node tests-next/types/strict-off-parity/run.cjs --baseline <checkout> [--head <checkout>]
//          [--out <dir>] [--keep]
// Compares with a checkout built by hand instead. `--out` keeps both outputs and the diff.

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');

const MAX_NAMED_TYPES = 5000;

const { values: options } = parseArgs({
  options: {
    baseline: { type: 'string' },
    head: { type: 'string', default: path.resolve(__dirname, '../../..') },
    out: { type: 'string' },
    keep: { type: 'boolean', default: false },
    'base-ref': { type: 'string', default: 'origin/develop' },
    'base-dir': { type: 'string' },
    'build-base': { type: 'boolean', default: false },
  },
});

assert.ok(
  options.baseline === undefined ||
    (options['build-base'] === false && options['base-dir'] === undefined),
  '--baseline cannot be combined with --build-base or --base-dir'
);

// Differences in these outputs are printed, never failing.
const INFORMATIONAL = new Set(['surface-providers.txt']);
// Outputs of the head checkout that must be empty.
const EMPTY = ['diagnostics.txt', 'equivalence.txt'];
// Written in the merge base folder: `building`, then the commit once it is built.
const BUILT_MARKER = '.strict-off-parity-base';

const fixture = path.join(__dirname, 'app');

function prepare(checkout, label) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), `strict-off-parity-${label}-`));
  const app = path.join(directory, 'app');

  fs.cpSync(fixture, app, { recursive: true });
  // The upload provider checks this folder while it registers.
  fs.mkdirSync(path.join(app, 'public/uploads'), { recursive: true });
  fs.symlinkSync(path.join(checkout, 'node_modules'), path.join(app, 'node_modules'), 'dir');

  return { directory, app };
}

function readTree(directory) {
  if (fs.existsSync(directory) === false) return {};

  return Object.fromEntries(
    fs
      .readdirSync(directory)
      .sort()
      .map((name) => [name, fs.readFileSync(path.join(directory, name), 'utf8')])
  );
}

function generateTypes(checkout, app) {
  const cli = path.join(checkout, 'packages/core/strapi/bin/strapi.js');

  const result = childProcess.spawnSync(process.execPath, [cli, 'ts:generate-types', '--silent'], {
    cwd: app,
    env: { ...process.env, NODE_ENV: 'development', STRAPI_TELEMETRY_DISABLED: 'true' },
    encoding: 'utf8',
    timeout: 300_000,
  });

  assert.equal(
    result.status,
    0,
    `ts:generate-types failed in ${checkout}:\n${result.stdout}\n${result.stderr}`
  );

  return readTree(path.join(app, 'types/generated'));
}

// Absolute paths differ between checkouts and temporary directories: print them relative to either.
function pathNormalizer(checkout, app) {
  const realCheckout = fs.realpathSync(checkout);
  const realApp = fs.realpathSync(app);

  return (text) =>
    text
      .split(realApp)
      .join('<app>')
      .split(app)
      .join('<app>')
      .split(realCheckout)
      .join('<checkout>')
      .split(checkout)
      .join('<checkout>');
}

function normalizePath(text, checkout, app) {
  return pathNormalizer(checkout, app)(text);
}

// TypeScript prints union members in the order it created their types, which moves whenever a
// checkout declares more types. Union members are sorted, through the TypeScript parser, so that only
// the members themselves are compared. Text the parser rejects is kept as printed.
function unionSorter(ts) {
  const sortIn = (prefix, text, suffix) => {
    const source = `${prefix}${text}${suffix}`;
    const file = ts.createSourceFile('union.ts', source, ts.ScriptTarget.Latest, false);

    if (file.parseDiagnostics.length > 0) return undefined;

    const print = (node) => {
      if (ts.isUnionTypeNode(node)) return node.types.map(print).sort().join(' | ');

      let output = '';
      let position = node.getStart(file);

      ts.forEachChild(node, (child) => {
        output += source.slice(position, child.getStart(file)) + print(child);
        position = child.getEnd();
      });

      return output + source.slice(position, node.getEnd());
    };

    const printed = print(file.statements[0]);

    return printed.slice(prefix.length, printed.length - suffix.length);
  };

  return {
    type: (text) => sortIn('type T = ', text, ';') ?? text,
    signature: (text) =>
      sortIn('type T = { ', text, ' };') ?? sortIn('type T = ', text, ';') ?? text,
  };
}

// The equivalence checks with the generated schema types they read.
function equivalenceFiles(app) {
  const list = (directory) =>
    fs.existsSync(directory)
      ? fs
          .readdirSync(directory)
          .sort()
          .map((name) => path.join(directory, name))
      : [];

  return [...list(path.join(app, 'types/generated')), ...list(path.join(app, 'equivalence'))];
}

function createProgram(ts, app, rootNames) {
  const configPath = path.join(app, 'tsconfig.json');
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, app);

  return ts.createProgram({
    rootNames: rootNames ?? parsed.fileNames,
    options: { ...parsed.options, noEmit: true, incremental: false },
  });
}

function formatDiagnostics(ts, program, checkout, app) {
  const diagnostics = ts.getPreEmitDiagnostics(program).map((diagnostic) => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');

    if (diagnostic.file === undefined) return `TS${diagnostic.code}: ${message}`;

    const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);

    return `${diagnostic.file.fileName}:${line + 1}:${character + 1} TS${diagnostic.code}: ${message}`;
  });

  // Sorted once normalized: the order of absolute paths depends on where the checkout sits.
  return diagnostics
    .map((diagnostic) => normalizePath(diagnostic, checkout, app))
    .sort()
    .join('\n');
}

// Prints the probes of `probes/<probe>.ts`, then every named type they reach whose declaration
// belongs to a Strapi package (a `packages/` file of the checkout, or the generated types of the
// application). Types named in `exclude` are neither printed nor walked. Returns the printed text
// and the names of the printed types.
function dumpSurface(ts, program, checkout, app, probe, exclude = new Set()) {
  const checker = program.getTypeChecker();
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;
  const packagesDirectory = path.join(fs.realpathSync(checkout), 'packages') + path.sep;
  const appDirectory = fs.realpathSync(app) + path.sep;
  const surface = program.getSourceFile(path.join(app, `probes/${probe}.ts`));

  assert.ok(surface !== undefined, `Missing probes/${probe}.ts in the fixture program`);

  // Members, functions and type parameters are printed inline by the type that holds them.
  const namedFlags =
    ts.SymbolFlags.Interface |
    ts.SymbolFlags.Class |
    ts.SymbolFlags.TypeAlias |
    ts.SymbolFlags.Enum |
    ts.SymbolFlags.ValueModule;
  const named = new Map();
  const queue = [];
  const visited = new Set();
  const normalize = pathNormalizer(checkout, app);
  const sortUnions = unionSorter(ts);

  const typeToString = (type, extraFlags = 0) =>
    sortUnions.type(normalize(checker.typeToString(type, undefined, flags | extraFlags)));
  const signatureToString = (signature) =>
    sortUnions.signature(normalize(checker.signatureToString(signature, undefined, flags)));

  const isStrapiDeclaration = (declaration) => {
    const fileName = fs.realpathSync(declaration.getSourceFile().fileName);

    return (
      (fileName.startsWith(packagesDirectory) &&
        fileName.includes(`${path.sep}node_modules${path.sep}`) === false) ||
      fileName.startsWith(appDirectory)
    );
  };

  const symbolName = (symbol) => checker.getFullyQualifiedName(symbol);

  const referenceArguments = (type) =>
    (type.flags & ts.TypeFlags.Object) !== 0 && (type.objectFlags & ts.ObjectFlags.Reference) !== 0
      ? checker.getTypeArguments(type)
      : undefined;

  // How a named type is printed:
  // - `full`: its body (an alias prints what it resolves to), members, call signatures and index
  //   signatures;
  // - `declaration`: a generic type, as declared. The body of a generic alias is not expanded: strict
  //   types gate inside alias bodies, and only what they resolve to must not change;
  // - `digest`: an instantiation of a generic type, printed by name (its type arguments) and the
  //   SHA-1 of its `full` print. Printing each instantiation in full takes hundreds of megabytes
  //   for the document filters; `--baseline <checkout> --out <dir>` keeps the full prints of both
  //   checkouts in `<dir>/full/{baseline,head}/`.
  // Instantiations whose type arguments still hold type parameters (the deferred types of generic
  // signatures) are not printed: their declaration is walked instead.
  const genericFlags =
    ts.TypeFlags.TypeParameter |
    ts.TypeFlags.Conditional |
    ts.TypeFlags.IndexedAccess |
    ts.TypeFlags.Index |
    ts.TypeFlags.Substitution;

  const isGeneric = (type, seen = new Set()) => {
    if (seen.has(type) === true) return false;
    seen.add(type);

    if ((type.flags & genericFlags) !== 0) return true;
    if (type.isUnionOrIntersection() === true && type.types.some((t) => isGeneric(t, seen))) {
      return true;
    }
    if (type.aliasTypeArguments?.some((t) => isGeneric(t, seen)) === true) return true;

    return referenceArguments(type)?.some((t) => isGeneric(t, seen)) === true;
  };

  // Records `type` under `name`, printed in `mode`. Returns false when `name` is excluded.
  const record = (name, type, mode) => {
    if (exclude.has(name) === true) return false;

    if (named.has(name) === false && named.size < MAX_NAMED_TYPES) {
      named.set(name, { type, mode });
      queue.push(type);
    }

    return true;
  };

  const visit = (type) => {
    if (type === undefined || visited.has(type)) return;
    visited.add(type);

    const symbol = type.aliasSymbol ?? type.getSymbol();
    const declaration = symbol?.declarations?.[0];

    if (
      symbol !== undefined &&
      declaration !== undefined &&
      isStrapiDeclaration(declaration) &&
      (symbol.flags & namedFlags) !== 0
    ) {
      const typeArguments =
        type.aliasSymbol === undefined ? referenceArguments(type) : type.aliasTypeArguments;

      if (typeArguments === undefined || typeArguments.length === 0) {
        if (record(symbolName(symbol), type, 'full') === false) return;
      } else {
        const declared = checker.getDeclaredTypeOfSymbol(symbol);
        const parameters = (declaration.typeParameters ?? []).map((p) => p.name.text);
        const declaredName = `${symbolName(symbol)}<${parameters.join(', ')}>`;

        if (record(declaredName, declared, 'declaration') === false) return;

        // The declaration itself, or a deferred instantiation, which the declaration stands for.
        if (typeArguments.some((typeArgument) => isGeneric(typeArgument)) === true) {
          if (type !== declared) return;
        } else {
          const name = `${symbolName(symbol)}<${typeArguments.map((t) => typeToString(t)).join(', ')}>`;

          if (record(name, type, 'digest') === false) return;
        }
      }
    }

    type.aliasTypeArguments?.forEach(visit);

    if (type.isUnionOrIntersection()) type.types.forEach(visit);

    referenceArguments(type)?.forEach(visit);

    for (const property of type.getProperties()) {
      const propertyDeclaration = property.valueDeclaration ?? property.declarations?.[0];

      if (propertyDeclaration === undefined || isStrapiDeclaration(propertyDeclaration)) {
        visit(checker.getTypeOfSymbol(property));
      }
    }

    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      signature.getParameters().forEach((parameter) => {
        const parameterDeclaration = parameter.valueDeclaration ?? parameter.declarations?.[0];

        if (parameterDeclaration !== undefined) {
          visit(checker.getTypeOfSymbolAtLocation(parameter, parameterDeclaration));
        }
      });
      visit(signature.getReturnType());
    }
  };

  const describe = (type, mode = 'full') => {
    // `InTypeAlias` prints the body of an alias instead of its name.
    const lines = [
      `  = ${typeToString(type, mode === 'full' ? ts.TypeFormatFlags.InTypeAlias : 0)}`,
    ];

    // Primitives and unions print fully inline, their apparent members are noise.
    const structured = (type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0;
    const properties = (structured ? [...type.getProperties()] : []).sort(
      (a, b) => Number(a.name > b.name) - Number(a.name < b.name)
    );

    for (const property of properties) {
      const declaration = property.valueDeclaration ?? property.declarations?.[0];

      // Members of built-in types (arrays, maps, strings) are the same in both checkouts.
      if (declaration !== undefined && isStrapiDeclaration(declaration) === false) continue;

      const optional = (property.flags & ts.SymbolFlags.Optional) !== 0 ? '?' : '';

      lines.push(
        `  ${property.name}${optional}: ${typeToString(checker.getTypeOfSymbol(property))}`
      );
    }

    for (const signature of type.getCallSignatures()) {
      lines.push(`  call ${signatureToString(signature)}`);
    }

    for (const kind of [ts.IndexKind.String, ts.IndexKind.Number]) {
      const index = checker.getIndexTypeOfType(type, kind);

      if (index !== undefined)
        lines.push(
          `  [${kind === ts.IndexKind.String ? 'string' : 'number'}]: ${typeToString(index)}`
        );
    }

    return lines;
  };

  const output = [];
  const fullOutput = [];
  // Symbol-keyed members print with a program-specific id (`__@iterator@162`).
  const finish = (text) => normalize(text).replace(/(__@\w+)@\d+/g, '$1');

  for (const statement of surface.statements) {
    if (ts.isTypeAliasDeclaration(statement) === false) continue;

    const type = checker.getTypeAtLocation(statement.name);

    const lines = describe(type);

    output.push(`probe ${statement.name.text}`, ...lines, '');
    fullOutput.push(`probe ${statement.name.text}`, ...lines, '');
    visit(type);
  }

  while (queue.length > 0) visit(queue.shift());

  // Names hold absolute paths: sorted as printed, whatever folder the checkout sits in.
  const printedNames = new Map([...named.keys()].map((name) => [name, finish(name)]));
  const names = [...named.keys()].sort(
    (a, b) =>
      Number(printedNames.get(a) > printedNames.get(b)) -
      Number(printedNames.get(a) < printedNames.get(b))
  );

  for (const name of names) {
    const { type, mode } = named.get(name);

    if (mode === 'digest') {
      const lines = describe(type).map(finish);
      const digest = crypto.createHash('sha1').update(lines.join('\n')).digest('hex');

      output.push(`type ${name}`, `  sha1 ${digest}`, '');
      fullOutput.push(`type ${name}`, ...lines, '');
    } else {
      const lines = describe(type, mode);

      output.push(`type ${name}`, ...lines, '');
      fullOutput.push(`type ${name}`, ...lines, '');
    }
  }

  if (named.size >= MAX_NAMED_TYPES) output.push(`(stopped after ${MAX_NAMED_TYPES} named types)`);

  return {
    text: finish(output.join('\n')),
    fullText: finish(fullOutput.join('\n')),
    names: new Set(names),
  };
}

function dumpSurfaces(ts, program, checkout, app) {
  const core = dumpSurface(ts, program, checkout, app, 'surface-core');
  const providers = dumpSurface(ts, program, checkout, app, 'surface-providers', core.names);

  return {
    outputs: { 'surface-core.txt': core.text, 'surface-providers.txt': providers.text },
    fullOutputs: { 'surface-core.txt': core.fullText, 'surface-providers.txt': providers.fullText },
  };
}

function collect(checkout, label) {
  const { directory, app } = prepare(checkout, label);

  try {
    const generated = generateTypes(checkout, app);
    const ts = require(require.resolve('typescript', { paths: [checkout] }));
    const program = createProgram(ts, app);
    const surfaces = dumpSurfaces(ts, program, checkout, app);

    return {
      directory,
      fullOutputs: surfaces.fullOutputs,
      outputs: {
        ...Object.fromEntries(
          Object.entries(generated).map(([name, content]) => [`generated/${name}`, content])
        ),
        'diagnostics.txt': formatDiagnostics(ts, program, checkout, app),
        'equivalence.txt': formatDiagnostics(
          ts,
          createProgram(ts, app, equivalenceFiles(app)),
          checkout,
          app
        ),
        ...surfaces.outputs,
      },
    };
  } finally {
    if (options.keep === false) fs.rmSync(directory, { recursive: true, force: true });
  }
}

function writeOutputs(directory, outputs) {
  for (const [name, content] of Object.entries(outputs)) {
    const file = path.join(directory, name);

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

// Diffs one output of both checkouts. A file missing on one side reads as empty.
function diffOutput(out, name) {
  const result = childProcess.spawnSync(
    'diff',
    [
      '-uN',
      '--label',
      `baseline/${name}`,
      '--label',
      `head/${name}`,
      path.join(out, 'baseline', name),
      path.join(out, 'head', name),
    ],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 * 256 }
  );

  // `diff` exits with 2 on trouble, e.g. an unreadable file, and prints nothing on stdout then.
  assert.notEqual(result.status, 2, `diff failed:\n${result.stderr}`);

  return result.stdout;
}

function compare(baselineCheckout, headCheckout) {
  const baseline = collect(baselineCheckout, 'baseline');
  const head = baselineCheckout === headCheckout ? baseline : collect(headCheckout, 'head');
  const out = options.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'strict-off-parity-out-'));

  writeOutputs(path.join(out, 'baseline'), baseline.outputs);
  writeOutputs(path.join(out, 'head'), head.outputs);
  writeOutputs(path.join(out, 'full/baseline'), baseline.fullOutputs);
  writeOutputs(path.join(out, 'full/head'), head.fullOutputs);

  const files = Object.keys({ ...baseline.outputs, ...head.outputs }).sort();
  const failures = [];
  const reviews = [];

  for (const file of files) {
    const equal = baseline.outputs[file] === head.outputs[file];
    const informational = INFORMATIONAL.has(file);

    console.log(`${equal ? 'same' : 'DIFF'} ${file}${informational ? ' (informational)' : ''}`);

    if (equal === true) continue;

    if (informational === true) reviews.push(diffOutput(out, file));
    else failures.push(diffOutput(out, file));
  }

  for (const file of EMPTY) {
    if (head.outputs[file] !== '') {
      failures.push(
        `The strict-off ${file.replace('.txt', '')} program has errors:\n${head.outputs[file]}`
      );
    }
  }

  fs.writeFileSync(path.join(out, 'parity.diff'), [...failures, ...reviews].join('\n'));

  if (reviews.length > 0) {
    console.log(
      `\nProvider types differ from the baseline (informational, they may only widen):\n${reviews.join('\n')}`
    );
  }

  if (failures.length === 0) {
    console.log('Strict-off parity holds.');
    if (options.out === undefined) fs.rmSync(out, { recursive: true, force: true });
  } else {
    console.error(
      `\nStrict-off parity broken. With strict types off, type generation and the types of ` +
        `@strapi/strapi and @strapi/types must equal the baseline's, and the head checkout must ` +
        `compile without errors:\n\n${failures.join('\n')}\nOutputs of both checkouts: ${out}`
    );
    process.exitCode = 1;
  }
}

function git(args) {
  const result = childProcess.spawnSync('git', args, { cwd: options.head, encoding: 'utf8' });

  return { status: result.status, output: result.stdout.trim(), error: result.stderr.trim() };
}

function runStep(label, command, args, cwd) {
  const start = Date.now();
  const result = childProcess.spawnSync(command, args, { cwd, stdio: 'inherit' });

  assert.equal(result.status, 0, `${label} failed in ${cwd}`);
  console.log(`${label}: ${Math.round((Date.now() - start) / 1000)}s`);
}

// The workspaces the fixture application imports (`@strapi/<name>` or a file in it): the merge base
// builds them with their dependencies, and nothing else.
function fixturePackages() {
  const names = new Set();
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);

      if (entry.isDirectory() === true) walk(file);
      else if (entry.name.endsWith('.ts') === true) {
        for (const match of fs.readFileSync(file, 'utf8').matchAll(/['"](@strapi\/[\w-]+)['"/]/g)) {
          names.add(match[1]);
        }
      }
    }
  };

  walk(fixture);

  return [...names].sort();
}

// Extracts the merge base with `git archive` (never a worktree: it stays outside the repository and
// its refs), installs it and builds the fixture's workspaces.
function buildBase(sha, directory) {
  const packages = fixturePackages();
  const from = packages.length === 1 ? packages[0] : `{${packages.join(',')}}`;

  const marker = path.join(directory, BUILT_MARKER);
  const inRepository =
    path.relative(path.resolve(options.head), directory).startsWith('..') === false;

  assert.ok(
    inRepository === false,
    `The merge base must be built outside the repository: ${directory}`
  );
  // Only a folder this helper created (a stale or interrupted build) is replaced.
  assert.ok(
    fs.existsSync(directory) === false ||
      fs.readdirSync(directory).length === 0 ||
      fs.existsSync(marker) === true,
    `${directory} is not empty and holds no merge base build: remove it or pick another --base-dir`
  );

  console.log(`Building the merge base ${sha} in ${directory}: ${packages.join(', ')}`);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(marker, 'building\n');

  runStep(
    'Extract',
    'bash',
    [
      '-o',
      'pipefail',
      '-c',
      'git -C "$1" archive "$2" | tar -x -C "$3"',
      'bash',
      options.head,
      sha,
      directory,
    ],
    directory
  );
  runStep('Install', 'yarn', ['install', '--mode=skip-build'], directory);
  runStep(
    'Build',
    'yarn',
    ['workspaces', 'foreach', '-R', '--from', from, '--topological-dev', '-pt', 'run', 'build'],
    directory
  );

  fs.writeFileSync(marker, `${sha}\n`);
}

// The baseline is the merge base of `--base-ref` and HEAD, built outside the repository.
function compareWithMergeBase() {
  const head = path.resolve(options.head);
  const ref = options['base-ref'];
  const base = git(['merge-base', ref, 'HEAD']);

  assert.equal(
    base.status,
    0,
    `Cannot find the merge base of ${ref} and HEAD in ${head}, fetch ${ref} first:\n${base.error}`
  );

  if (base.output === git(['rev-parse', 'HEAD']).output) {
    console.log(`HEAD is the merge base of ${ref} (${base.output}): it is its own baseline.`);
    compare(head, head);
    return;
  }

  const directory = path.resolve(
    options['base-dir'] ?? path.join(os.tmpdir(), 'strapi-strict-off-parity-base', base.output)
  );
  const marker = path.join(directory, BUILT_MARKER);
  const built =
    fs.existsSync(marker) === true && fs.readFileSync(marker, 'utf8').trim() === base.output;

  if (built === false && options['build-base'] === false) {
    console.error(
      `The baseline, the merge base ${base.output} of ${ref} and HEAD, is not built in ${directory}.\n` +
        'Build it (outside the repository) and compare: yarn test:types:strict-off --build-base'
    );
    process.exitCode = 1;
    return;
  }

  if (built === false) buildBase(base.output, directory);

  console.log(`Baseline: the merge base ${base.output} of ${ref} and HEAD, built in ${directory}`);
  compare(directory, head);
}

module.exports = { dumpSurface, formatDiagnostics };

if (require.main === module) {
  if (options.baseline === undefined) compareWithMergeBase();
  else compare(path.resolve(options.baseline), path.resolve(options.head));
}
