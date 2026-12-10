'use strict';

// Strict-off any parity: every `any` that the merge base declares in the exported types of
// `@strapi/strapi` and `@strapi/types` is still `any` with strict types off.
//
// An application or plugin reads and assigns these `any`s. Narrowing one (`any` to `unknown`, to a
// specific type) breaks code outside the repository, even when every reader inside it still
// compiles. The pins are generated from the merge base on every run, nothing is committed:
//   1. walk the exports of the baseline's `@strapi/strapi` and `@strapi/types`, and from each one
//      the members, the parameters and result of a single call signature and the string index
//      signature, 4 levels deep, through intersections and optional or nullable members
//      (`NonNullable<…>`) but not other unions (an `any` member of a union makes the whole union
//      `any`), within the declarations of the surface packages;
//   2. write one `IsAny<…>` pin per `any` position, as a type expression on the head's packages
//      (`IsAny<ReturnType<HS.Core.Strapi["hook"]>>`), and compile them in one program, without
//      `Settings.strict`.
// A pin that compiles to `false` is a narrowed `any`; one that does not compile is a position the
// head no longer has. Both fail.
//
// Usage: node tests-next/types/strict-off-parity/any.cjs [baseline options of base.cjs] [--list]
// `--list` prints every position it pins.

const fs = require('node:fs');
const path = require('node:path');

const { parseOptions, resolveBaseline } = require('./base.cjs');
const { ts, createProgram, entryOf } = require('./programs.cjs');

// The packages whose exports are walked, by namespace alias; `@strapi/strapi` re-exports
// `@strapi/types`, so a name both export is walked once, from `@strapi/strapi`.
const ENTRIES = [
  { alias: 'S', name: '@strapi/strapi' },
  { alias: 'T', name: '@strapi/types' },
];
const DEPTH = 4;
const NARROWED = "Type 'false' does not satisfy the constraint 'true'.";

const enumerateFile = path.join(__dirname, '__strict-off-any-enumerate__.ts');
const pinsFile = path.join(__dirname, '__strict-off-any-pins__.ts');

// The identifier as a property name in an indexed access type.
const key = (name) => JSON.stringify(name);

/**
 * The positions where `type` (or what it reaches) is `any`, as type expressions built on
 * `expression`, in the declarations of `directories` only.
 */
function anyPositions(checker, type, expression, directories) {
  const positions = [];
  const inSurface = (symbol) => {
    const file = (symbol.valueDeclaration ?? symbol.declarations?.[0])?.getSourceFile().fileName;

    return file !== undefined && directories.some((directory) => file.startsWith(directory));
  };

  const walk = (current, text, depth, stack) => {
    if ((current.flags & ts.TypeFlags.Any) !== 0) {
      positions.push(text);
      return;
    }
    if (depth === 0 || stack.has(current) === true) return;
    if (current.isUnion() === true) {
      // An optional or nullable member (`T | undefined`): its `any`s are those of `T`, as
      // `NonNullable<>` reads it (it removes `undefined` and `null`, not `void`).
      const defined = current.types.filter(
        (member) => (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) === 0
      );

      if (defined.length === 1) walk(defined[0], `NonNullable<${text}>`, depth, stack);
      return;
    }
    if ((current.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) === 0) return;

    const next = new Set(stack).add(current);

    for (const property of checker.getPropertiesOfType(current)) {
      if (property.name.startsWith('__@') === true || inSurface(property) === false) continue;
      walk(checker.getTypeOfSymbol(property), `${text}[${key(property.name)}]`, depth - 1, next);
    }

    const signatures = current.getCallSignatures();

    // TODO @Nico overloads are not walked: `Parameters<>` and `ReturnType<>` read the last
    // signature only, so an `any` of another overload has no pin.
    if (signatures.length === 1) {
      const [signature] = signatures;

      signature.getParameters().forEach((parameter, index) => {
        const declaration = parameter.valueDeclaration ?? parameter.declarations?.[0];

        if (declaration === undefined) return;
        walk(
          checker.getTypeOfSymbolAtLocation(parameter, declaration),
          `Parameters<${text}>[${index}]`,
          depth - 1,
          next
        );
      });
      walk(signature.getReturnType(), `ReturnType<${text}>`, depth - 1, next);
    }

    const index = checker.getIndexTypeOfType(current, ts.IndexKind.String);

    if (index !== undefined) walk(index, `${text}[string]`, depth - 1, next);
  };

  walk(type, expression, DEPTH, new Set());

  return positions;
}

/**
 * Every `any` position of the baseline's exports, as expressions on the `B<alias>` namespaces, with
 * the export they start from. Generic types are not walked: their `any`s depend on their arguments.
 */
function baselinePositions(baseline) {
  const imports = ENTRIES.map(
    ({ alias, name }) => `import type * as B${alias} from '${entryOf(baseline, name)}';`
  );
  const program = createProgram(
    new Map([[enumerateFile, `${imports.join('\n')}\nexport {};\n`]]),
    baseline
  );
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(enumerateFile);
  const directories = ['packages/core/types', 'packages/core/core', 'packages/core/strapi'].map(
    (directory) => path.join(baseline, directory) + path.sep
  );
  const positions = new Map();
  const walked = new Set();

  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    const binding = statement.importClause.namedBindings.name;
    const alias = binding.text.slice(1);
    const visited = new Set();

    const walkModule = (moduleSymbol, prefix) => {
      if (visited.has(moduleSymbol) === true) return;
      visited.add(moduleSymbol);

      for (const exported of checker.getExportsOfModule(moduleSymbol)) {
        const name = `${prefix}${exported.name}`;
        const target =
          (exported.flags & ts.SymbolFlags.Alias) !== 0
            ? checker.getAliasedSymbol(exported)
            : exported;
        const isModule = (target.flags & ts.SymbolFlags.Module) !== 0;

        if (isModule === true) walkModule(target, `${name}.`);
        if (walked.has(name) === true) continue;
        walked.add(name);

        const roots = [];

        if ((target.flags & (ts.SymbolFlags.Type & ~ts.SymbolFlags.TypeParameter)) !== 0) {
          const parameters = target.declarations?.[0]?.typeParameters ?? [];

          if (parameters.length === 0) {
            roots.push([checker.getDeclaredTypeOfSymbol(target), `B${alias}.${name}`]);
          }
        }
        if ((target.flags & ts.SymbolFlags.Value) !== 0 && isModule === false) {
          roots.push([checker.getTypeOfSymbol(target), `(typeof B${alias}.${name})`]);
        }

        for (const [type, expression] of roots) {
          for (const position of anyPositions(checker, type, expression, directories)) {
            if (positions.has(position) === false) positions.set(position, name);
          }
        }
      }
    };

    walkModule(checker.getAliasedSymbol(checker.getSymbolAtLocation(binding)), '');
  }

  return positions;
}

// The text of a type expression of the pins file, as the head resolves it.
function headTypeText(program, statement) {
  const checker = program.getTypeChecker();
  const [argument] = statement.type.typeArguments[0].typeArguments;

  return checker.typeToString(
    checker.getTypeFromTypeNode(argument),
    undefined,
    ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias
  );
}

/**
 * Compiles one pin per baseline `any` position against the head. Returns the positions, and those
 * that failed: `narrowed` (no longer `any`) or `missing` (the head has no such position).
 */
function checkAnyParity(baselineFolder) {
  // Real path: the baseline's own imports resolve through real paths (macOS `/var` is `/private/var`).
  const baseline = fs.realpathSync(baselineFolder);
  const positions = [...baselinePositions(baseline).keys()];
  const label = (position) => position.replace(/\bB([ST])\./g, '');
  const lines = [
    ...ENTRIES.map(({ alias, name }) => `import type * as H${alias} from '${name}';`),
    'type IsAny<T> = 0 extends 1 & T ? true : false;',
    'type Expect<T extends true> = T;',
  ];
  const firstPinLine = lines.length;

  positions.forEach((position, index) => {
    lines.push(
      `export type Pin${index} = Expect<IsAny<${position.replace(/\bB([ST])\./g, 'H$1.')}>>;`
    );
  });

  const program = createProgram(new Map([[pinsFile, `${lines.join('\n')}\n`]]), undefined);
  const source = program.getSourceFile(pinsFile);
  const failures = new Map();
  const other = [];

  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    const index =
      diagnostic.file?.fileName === pinsFile
        ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line - firstPinLine
        : -1;

    if (positions[index] === undefined) {
      other.push(ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
      continue;
    }

    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
    const failure = failures.get(index) ?? { position: label(positions[index]), messages: [] };

    if (message === NARROWED) {
      failure.narrowed = headTypeText(program, source.statements[firstPinLine + index]);
    } else {
      failure.messages.push(`TS${diagnostic.code}: ${message}`);
    }
    failures.set(index, failure);
  }

  // The shortest positions first: the declaration that changed, then what reaches it.
  const sorted = [...failures.values()].sort((a, b) => a.position.length - b.position.length);

  return {
    positions: positions.map(label),
    narrowed: sorted.filter((failure) => failure.narrowed !== undefined),
    missing: sorted.filter((failure) => failure.narrowed === undefined),
    other,
  };
}

function main() {
  const started = Date.now();
  const values = parseOptions({ list: { type: 'boolean', default: false } });
  const { directory, description } = resolveBaseline(values);
  const { positions, narrowed, missing, other } = checkAnyParity(directory);
  const seconds = Math.round((Date.now() - started) / 100) / 10;

  console.log(`Baseline: ${description}`);
  console.log(`${positions.length} any positions in the baseline's exported types (${seconds}s)`);
  if (values.list === true) for (const position of positions) console.log(`  ${position}`);

  for (const message of other) console.error(`Pins file error: ${message}`);

  if (narrowed.length === 0 && missing.length === 0 && other.length === 0) {
    console.log('Strict-off any parity holds: every any of the baseline is still any.');
    return;
  }

  for (const { position, narrowed: type } of narrowed) {
    console.error(`NARROWED ${position}\n  baseline: any\n  head:     ${type}`);
  }
  for (const { position, messages } of missing) {
    console.error(`MISSING ${position}\n  ${messages.join('\n  ')}`);
  }
  console.error(
    `\nStrict-off any parity broken: ${narrowed.length} narrowed, ${missing.length} missing. ` +
      'With strict types off, an exported any of the baseline must stay any: applications and ' +
      'plugins read and assign it. Keep the any on the strict-off side (gate the new type with ' +
      'IsStrict) or restore the member.'
  );
  process.exitCode = 1;
}

module.exports = { anyPositions, checkAnyParity };

if (require.main === module) main();
