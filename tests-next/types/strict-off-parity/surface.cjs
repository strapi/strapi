'use strict';

// Strict-off surface parity: with strict types off, every export of `@strapi/strapi` (which
// re-exports `@strapi/types`) and every Strapi type it reaches is the merge base's, or adds to it.
//
// For each checkout, one program over a probe file (`export type P<n> = BS.<export>`, one per export
// of the merge base; a generic type takes its constraints, and its defaults too when every type
// parameter has one) prints, as structured entries:
//   - each probe: its members, call signatures and index signatures;
//   - each named type declared by a Strapi workspace that the probes reach, walked through members,
//     signatures, index signatures, union members and type arguments: a type in full, a generic type
//     as declared (its type parameters and members), an instantiation in full.
// Types print with their export path (`Core.Service`), never their file: moving an exported type to
// another file changes nothing. Unions print sorted, a type argument equal to its type parameter's
// default is left out, and a signature's trailing defaulted type parameters print substituted.
//
// The policy is additions-tolerant, for this branch and for develop after it:
//   - passes: a new export, a new named type, a new optional member, a new type parameter with a
//     default;
//   - fails: a removed export, type or member, a member whose type, optionality or `readonly`
//     modifier changed, a new required member, a new member next to an `any` string index signature
//     (a read of that name was `any`), a changed call or index signature, a changed type parameter.
// A failure is a change of the strict-off types that applications and plugins compile against: keep
// the merge base's type on the strict-off side (gate the new one with `IsStrict`).
//
// Usage: node tests-next/types/strict-off-parity/surface.cjs [baseline options of base.cjs]
//          [--out <dir>] [--verbose]
// `--out` writes both surfaces as text, `--verbose` lists the additions.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parseOptions, repository, resolveBaseline } = require('./base.cjs');
const { ts, createProgram, entryOf } = require('./programs.cjs');

const MAX_NAMED_TYPES = 5000;
const probeFile = path.join(__dirname, '__strict-off-surface__.ts');

const FORMAT =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseFullyQualifiedType |
  ts.TypeFormatFlags.WriteArrayAsGenericType;
const NAMED =
  ts.SymbolFlags.Interface |
  ts.SymbolFlags.Class |
  ts.SymbolFlags.TypeAlias |
  ts.SymbolFlags.Enum |
  ts.SymbolFlags.ValueModule;
const GENERIC =
  ts.TypeFlags.TypeParameter |
  ts.TypeFlags.Conditional |
  ts.TypeFlags.IndexedAccess |
  ts.TypeFlags.Index |
  ts.TypeFlags.Substitution;

const has = (flags, mask) => (flags & mask) !== 0;

// Whether a member cannot be assigned: a `readonly` modifier, a member of a readonly mapped type
// (`Readonly<T>`), or an accessor without a setter. The checker does not expose its own test:
// `getCheckFlags` and `getDeclarationModifierFlagsFromSymbol` are TypeScript internals.
const isReadonly = (property) =>
  has(ts.getCheckFlags(property), ts.CheckFlags.Readonly) ||
  has(ts.getDeclarationModifierFlagsFromSymbol(property), ts.ModifierFlags.Readonly) ||
  (has(property.flags, ts.SymbolFlags.Accessor) &&
    has(property.flags, ts.SymbolFlags.SetAccessor) === false);

// Parses `text` as one type, or returns `undefined`.
const parseType = (text) => {
  const source = ts.createSourceFile(
    '__wrap__.ts',
    `type __T = ${text};`,
    ts.ScriptTarget.Latest,
    true
  );

  return source.parseDiagnostics.length === 0 && source.statements.length === 1
    ? { node: source.statements[0].type, source }
    : undefined;
};

const isKeyword = (node) =>
  node.kind >= ts.SyntaxKind.FirstKeyword && node.kind <= ts.SyntaxKind.LastKeyword;

// A text substituted into a type position, parenthesized unless it is one operand already (a
// reference, an array, a keyword, a literal…): `A<X> | B<Y>` in `keyof T` reads `keyof (A<X> | B<Y>)`.
const wrap = (text) => {
  const parsed = parseType(text);
  const operand =
    parsed !== undefined &&
    (ts.isTypeReferenceNode(parsed.node) ||
      ts.isArrayTypeNode(parsed.node) ||
      ts.isIndexedAccessTypeNode(parsed.node) ||
      ts.isTypeQueryNode(parsed.node) ||
      ts.isImportTypeNode(parsed.node) ||
      ts.isLiteralTypeNode(parsed.node) ||
      ts.isTemplateLiteralTypeNode(parsed.node) ||
      ts.isTupleTypeNode(parsed.node) ||
      ts.isTypeLiteralNode(parsed.node) ||
      ts.isParenthesizedTypeNode(parsed.node) ||
      isKeyword(parsed.node));

  return operand ? text : `(${text})`;
};

// `text` without the parentheses around the whole type, if any.
const unwrap = (text) => {
  const parsed = parseType(text);

  return parsed !== undefined && ts.isParenthesizedTypeNode(parsed.node)
    ? parsed.node.type.getText(parsed.source)
    : text;
};

/**
 * Rewrites printed type text through the TypeScript parser. `kind` is `type`, or `signature` for a
 * call signature (`(a: A): R`). Union members are sorted; a type reference named in `env` (a type
 * parameter) takes its text; a reference to a generic of `generics` (name to type parameters) and
 * an import type (`onImport(node, source, args)`) drop the trailing type arguments that equal their
 * parameter's default. Text the parser rejects is returned as is.
 */
function rewrite(text, kind, { env = new Map(), generics = new Map(), onImport } = {}) {
  const [prefix, suffix] = kind === 'type' ? ['type __T = ', ';'] : ['type __T = { ', ' };'];
  const source = ts.createSourceFile(
    '__canonical__.ts',
    `${prefix}${text}${suffix}`,
    ts.ScriptTarget.Latest,
    true
  );

  if (source.parseDiagnostics.length > 0) return text;

  const emit = (node) => {
    const children = (from) => {
      let output = '';
      let position = from;

      ts.forEachChild(node, (child) => {
        if (child.end <= position) return;
        output += source.text.slice(position, child.getStart(source)) + emit(child);
        position = child.getEnd();
      });

      return output + source.text.slice(position, node.getEnd());
    };

    if (ts.isUnionTypeNode(node)) {
      return [...new Set(node.types.map(emit))].sort().join(' | ');
    }

    if (ts.isImportTypeNode(node) && onImport !== undefined) {
      return onImport(node, source, (node.typeArguments ?? []).map(emit));
    }

    if (ts.isTypeReferenceNode(node)) {
      const name = node.typeName.getText(source);

      if (node.typeArguments === undefined && env.has(name)) return env.get(name);
      if (node.typeArguments !== undefined && generics.has(name)) {
        const args = trimDefaults(node.typeArguments.map(emit), generics.get(name));

        return `${name}${args.length > 0 ? `<${args.join(', ')}>` : ''}`;
      }
    }

    return children(node.getStart(source));
  };

  const declaration = source.statements[0];

  return emit(kind === 'type' ? declaration.type : declaration.type.members[0]);
}

// `args` without the trailing ones that equal their type parameter's default (`parameters`, with
// defaults printed in terms of the earlier parameters).
function trimDefaults(args, parameters) {
  let count = args.length;

  while (count > 0 && parameters[count - 1]?.default !== undefined) {
    const env = new Map(
      parameters.slice(0, count - 1).map((parameter, index) => [parameter.name, wrap(args[index])])
    );
    const expected = rewrite(parameters[count - 1].default, 'type', { env });

    if (unwrap(expected) !== unwrap(args[count - 1])) break;
    count -= 1;
  }

  return args.slice(0, count);
}

/**
 * The exports of an entry module, as `Map<symbol, string[]>` of their export paths
 * (`Core.Service`), and the list of `{ path, symbol }` in walk order.
 */
function exportsOf(checker, moduleSymbol) {
  const paths = new Map();
  const list = [];
  const visited = new Set();

  const walk = (current, prefix) => {
    if (visited.has(current) === true) return;
    visited.add(current);

    for (const exported of checker.getExportsOfModule(current)) {
      const target = has(exported.flags, ts.SymbolFlags.Alias)
        ? checker.getAliasedSymbol(exported)
        : exported;
      const exportPath = `${prefix}${exported.name}`;

      paths.set(target, [...(paths.get(target) ?? []), exportPath]);
      list.push({ path: exportPath, symbol: target });
      if (has(target.flags, ts.SymbolFlags.Module)) walk(target, `${exportPath}.`);
    }
  };

  walk(moduleSymbol, '');

  return { paths, list };
}

/**
 * Prints the types of `program` canonically (see the file header). `preferred` holds the export
 * paths of the merge base: a type exported under several paths prints with one the merge base has,
 * so a new alias of an existing type does not rename it.
 */
function createPrinter(program, checkout, { exportPaths, preferred = new Set(), qualifier = '' }) {
  const checker = program.getTypeChecker();
  const packages = `${checkout}${path.sep}packages${path.sep}`;
  const parameterCache = new Map();

  const isWorkspaceFile = (fileName) =>
    fileName.startsWith(packages) &&
    fileName.includes(`${path.sep}node_modules${path.sep}`) === false;

  // The name a symbol prints with: its export path, or for a type no entry exports, its package and
  // file. `undefined` for a symbol outside the workspaces.
  const nameOf = (symbol) => {
    const paths = exportPaths.get(symbol);

    if (paths !== undefined) {
      const sorted = [...paths].sort(
        (a, b) => a.split('.').length - b.split('.').length || Number(a > b) - Number(a < b)
      );

      return `${qualifier}${sorted.find((name) => preferred.has(name)) ?? sorted[0]}`;
    }

    const file = symbol.declarations?.[0]?.getSourceFile().fileName;

    if (file === undefined || isWorkspaceFile(file) === false) return undefined;

    // TODO @Nico a type that no entry exports still prints with its file: moving it to another file
    // reads as a removed type and a new one.
    const relative = path.relative(checkout, file).replace(/(\.d)?\.[cm]?ts$/, '');

    return qualifier === ''
      ? `<${relative}>.${checker.getFullyQualifiedName(symbol).replace(/^".*"\./, '')}`
      : 'never';
  };

  const resolveImport = (specifier, qualified) => {
    const file = ['.d.ts', '.ts', '.d.mts', '.d.cts', '/index.d.ts']
      .map((extension) => program.getSourceFile(`${specifier}${extension}`))
      .find((source) => source !== undefined);
    let symbol = file === undefined ? undefined : checker.getSymbolAtLocation(file);

    for (const part of qualified === undefined ? [] : qualified.split('.')) {
      if (symbol === undefined) break;
      symbol =
        checker.getExportsOfModule(symbol).find((exported) => exported.name === part) ??
        symbol.exports?.get(part);
      if (symbol !== undefined && has(symbol.flags, ts.SymbolFlags.Alias)) {
        symbol = checker.getAliasedSymbol(symbol);
      }
    }

    return symbol;
  };

  // The type parameters of a generic symbol, with their defaults printed canonically.
  const parametersOf = (symbol) => {
    if (parameterCache.has(symbol)) return parameterCache.get(symbol);
    parameterCache.set(symbol, []);

    const declaration = symbol.declarations?.find((node) => node.typeParameters !== undefined);
    const parameters = (declaration?.typeParameters ?? []).map((parameter) => ({
      name: parameter.name.text,
      default:
        parameter.default === undefined
          ? undefined
          : typeText(checker.getTypeFromTypeNode(parameter.default)),
      constraint:
        parameter.constraint === undefined
          ? undefined
          : typeText(checker.getTypeFromTypeNode(parameter.constraint)),
    }));

    parameterCache.set(symbol, parameters);

    return parameters;
  };

  const onImport = (node, source, args) => {
    const specifier = node.argument.literal.text;
    const qualified = node.qualifier?.getText(source);
    const symbol = resolveImport(specifier, qualified);
    const name = symbol === undefined ? undefined : nameOf(symbol);
    const kept = symbol === undefined ? args : trimDefaults(args, parametersOf(symbol));
    // Outside the workspaces: a third-party type, which both checkouts resolve from the head.
    const shown = qualifier === '' ? specifier.split(repository).join('<head>') : specifier;
    const printed = name ?? `import("${shown}")${qualified === undefined ? '' : `.${qualified}`}`;

    return `${node.isTypeOf ? 'typeof ' : ''}${printed}${kept.length > 0 ? `<${kept.join(', ')}>` : ''}`;
  };

  const canonical = (text, kind, env = new Map()) => rewrite(text, kind, { env, onImport });

  const typeText = (type, flags = 0) =>
    canonical(checker.typeToString(type, undefined, FORMAT | flags), 'type');

  const signatureText = (signature) =>
    canonical(checker.signatureToString(signature, undefined, FORMAT), 'signature');

  return {
    checker,
    isWorkspaceFile,
    nameOf,
    parametersOf,
    canonical,
    typeText,
    signatureText,
  };
}

/**
 * The structured surface of a checkout: `Map<key, entry>`, keys `export <path>` for probes,
 * `type <name>` for named types and instantiations, `generic <name>` for generic declarations.
 * An entry:
 * `{ body, members: Map<name, { optional, readonly, type }>, calls, constructs, indexes, parameters }`.
 */
function surfaceOf(program, file, probes, printer) {
  const { checker, isWorkspaceFile, nameOf, parametersOf, typeText, signatureText } = printer;
  const source = program.getSourceFile(file);
  const entries = new Map();
  const queue = [];
  const visited = new Set();

  const isWorkspaceDeclaration = (declaration) =>
    isWorkspaceFile(declaration.getSourceFile().fileName);

  const referenceArguments = (type) =>
    has(type.flags, ts.TypeFlags.Object) && has(type.objectFlags, ts.ObjectFlags.Reference)
      ? checker.getTypeArguments(type)
      : undefined;

  const isGeneric = (type, seen = new Set()) => {
    if (seen.has(type)) return false;
    seen.add(type);
    if (has(type.flags, GENERIC)) return true;
    if (type.isUnionOrIntersection() && type.types.some((t) => isGeneric(t, seen))) return true;
    if (type.aliasTypeArguments?.some((t) => isGeneric(t, seen)) === true) return true;

    return referenceArguments(type)?.some((t) => isGeneric(t, seen)) === true;
  };

  const describe = (type, bodyFlags = 0) => {
    const structured = has(type.flags, ts.TypeFlags.Object | ts.TypeFlags.Intersection);
    const members = new Map();

    for (const property of structured ? type.getProperties() : []) {
      const declaration = property.valueDeclaration ?? property.declarations?.[0];

      // Members of built-in types (arrays, maps, strings) are the same in both checkouts.
      if (declaration !== undefined && isWorkspaceDeclaration(declaration) === false) continue;

      members.set(property.name.replace(/(__@\w+)@\d+/, '$1'), {
        optional: has(property.flags, ts.SymbolFlags.Optional),
        readonly: isReadonly(property),
        type: typeText(checker.getTypeOfSymbol(property)),
      });
    }

    const index = (kind) => {
      const indexType = checker.getIndexTypeOfType(type, kind);

      return indexType === undefined ? undefined : typeText(indexType);
    };

    return {
      // A structured type's body flattens its members, which are compared one by one.
      body: structured ? undefined : typeText(type, bodyFlags),
      structured,
      members,
      calls: type.getCallSignatures().map(signatureText),
      constructs: type.getConstructSignatures().map(signatureText),
      indexes: { string: index(ts.IndexKind.String), number: index(ts.IndexKind.Number) },
    };
  };

  const record = (key, build, type) => {
    if (entries.has(key) || entries.size >= MAX_NAMED_TYPES) return;
    entries.set(key, build);
    queue.push(type);
  };

  const visit = (type) => {
    if (type === undefined || visited.has(type)) return;
    visited.add(type);

    const symbol = type.aliasSymbol ?? type.getSymbol();
    const declaration = symbol?.declarations?.[0];
    const name = symbol === undefined ? undefined : nameOf(symbol);

    if (
      name !== undefined &&
      declaration !== undefined &&
      isWorkspaceDeclaration(declaration) &&
      has(symbol.flags, NAMED)
    ) {
      const typeArguments =
        type.aliasSymbol === undefined ? referenceArguments(type) : type.aliasTypeArguments;

      if (typeArguments === undefined || typeArguments.length === 0) {
        record(`type ${name}`, () => describe(type, ts.TypeFormatFlags.InTypeAlias), type);
      } else {
        const declared = checker.getDeclaredTypeOfSymbol(symbol);

        record(
          `generic ${name}`,
          () => ({ ...describe(declared), parameters: parametersOf(symbol) }),
          declared
        );

        if (typeArguments.some((argument) => isGeneric(argument))) {
          // A deferred instantiation: its declaration stands for it.
          if (type !== declared) return;
        } else {
          const args = trimDefaults(
            typeArguments.map((argument) => typeText(argument)),
            parametersOf(symbol)
          );

          record(
            `type ${name}${args.length > 0 ? `<${args.join(', ')}>` : ''}`,
            () => describe(type, ts.TypeFormatFlags.InTypeAlias),
            type
          );
        }
      }
    }

    type.aliasTypeArguments?.forEach(visit);
    if (type.isUnionOrIntersection()) type.types.forEach(visit);
    referenceArguments(type)?.forEach(visit);

    for (const property of type.getProperties()) {
      const propertyDeclaration = property.valueDeclaration ?? property.declarations?.[0];

      if (propertyDeclaration === undefined || isWorkspaceDeclaration(propertyDeclaration)) {
        visit(checker.getTypeOfSymbol(property));
      }
    }

    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      for (const parameter of signature.getParameters()) {
        const parameterDeclaration = parameter.valueDeclaration ?? parameter.declarations?.[0];

        if (parameterDeclaration !== undefined) {
          visit(checker.getTypeOfSymbolAtLocation(parameter, parameterDeclaration));
        }
      }
      visit(signature.getReturnType());
    }

    // The values of an index signature: a type that only `[key: string]: T` reaches.
    for (const kind of [ts.IndexKind.String, ts.IndexKind.Number]) {
      visit(checker.getIndexTypeOfType(type, kind));
    }
  };

  const probeAliases = source.statements.filter(ts.isTypeAliasDeclaration);

  probeAliases.forEach((statement, index) => {
    const type = checker.getTypeAtLocation(statement.name);

    entries.set(`export ${probes[index].path}`, () => describe(type));
    visit(type);
  });

  while (queue.length > 0) visit(queue.shift());

  // Built after the walk: a lazy entry prints once, with every name known.
  const surface = new Map();

  for (const [key, build] of [...entries].sort(([a], [b]) => Number(a > b) - Number(a < b))) {
    surface.set(key, build());
  }

  return { surface, truncated: entries.size >= MAX_NAMED_TYPES };
}

// One probe per export of the merge base's `@strapi/strapi`: a type with its constraints as type
// arguments (a constraint naming an earlier parameter takes that parameter's argument), a value as
// `typeof`. Constraints print with export paths on `BS`; a type no entry exports becomes `never`.
// A generic type whose type parameters all have a default gets a second probe without type
// arguments: a type gated on a parameter (`MediaValue<TMultiple = false>`) resolves at its
// constraint (`boolean`) to the union of its sides, where an `any` side hides the other.
// TODO @Nico a gated generic with a type parameter without a default is probed at its constraints
// only: hand-written pins and the parity fixtures cover its instantiations.
function probesOf(baseline) {
  const entry = entryOf(baseline, '@strapi/strapi');
  const program = createProgram(
    new Map([[probeFile, `import type * as BS from '${entry}';\nexport {};\n`]]),
    baseline
  );
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(`${entry}.d.ts`));
  const { paths, list } = exportsOf(checker, moduleSymbol);
  const printer = createPrinter(program, baseline, { exportPaths: paths, qualifier: 'BS.' });
  const probes = [];

  for (const { path: exportPath, symbol } of list) {
    if (has(symbol.flags, ts.SymbolFlags.Type & ~ts.SymbolFlags.TypeParameter)) {
      const env = new Map();
      const parameters = printer.parametersOf(symbol);
      const args = parameters.map(({ name, constraint }) => {
        const text =
          constraint === undefined ? 'unknown' : printer.canonical(constraint, 'type', env);
        // A third-party constraint (the zod schemas of the MCP types) takes `never`: checking
        // zod's deep generics at their constraints does not terminate in memory.
        const argument = text.includes('import("') ? 'never' : wrap(text);

        env.set(name, argument);

        return argument;
      });

      probes.push({
        path: exportPath,
        text: `BS.${exportPath}${args.length > 0 ? `<${args.join(', ')}>` : ''}`,
      });

      if (
        parameters.length > 0 &&
        parameters.every((parameter) => parameter.default !== undefined)
      ) {
        probes.push({ path: `${exportPath} (defaults)`, text: `BS.${exportPath}` });
      }
    }
    if (
      has(symbol.flags, ts.SymbolFlags.Value) &&
      has(symbol.flags, ts.SymbolFlags.ValueModule) === false
    ) {
      probes.push({ path: `${exportPath} (value)`, text: `typeof BS.${exportPath}` });
    }
  }

  return { probes, preferred: new Set(list.map(({ path: exportPath }) => exportPath)) };
}

/**
 * The surface of one checkout, from the probes of the merge base. `baseline` is the baseline folder
 * when `checkout` is the baseline, `undefined` for the head.
 */
function collect(checkout, probes, { baseline, preferred }) {
  const entry = baseline === undefined ? '@strapi/strapi' : entryOf(checkout, '@strapi/strapi');
  const text = [
    `import type * as BS from '${entry}';`,
    ...probes.map((probe, index) => `export type P${index} = ${probe.text};`),
    '',
  ].join('\n');
  const program = createProgram(new Map([[probeFile, text]]), baseline);
  const checker = program.getTypeChecker();
  const entrySource =
    baseline === undefined
      ? program
          .getSourceFiles()
          .find((source) => source.fileName === `${entryOf(repository, '@strapi/strapi')}.d.ts`)
      : program.getSourceFile(`${entry}.d.ts`);
  const { paths } = exportsOf(checker, checker.getSymbolAtLocation(entrySource));
  const printer = createPrinter(program, checkout, { exportPaths: paths, preferred });
  const errors = new Map();

  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    if (diagnostic.file?.fileName !== probeFile) continue;

    const line = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line - 1;

    errors.set(
      probes[line]?.path ?? `line ${line + 1}`,
      ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')
    );
  }

  return { ...surfaceOf(program, probeFile, probes, printer), errors };
}

const parse = (text, kind) => {
  const [prefix, suffix] = kind === 'type' ? ['type __T = ', ';'] : ['type __T = { ', ' };'];
  const source = ts.createSourceFile(
    '__compare__.ts',
    `${prefix}${text}${suffix}`,
    ts.ScriptTarget.Latest,
    true
  );

  if (source.parseDiagnostics.length > 0) return undefined;

  const declaration = source.statements[0];

  return {
    source,
    offset: prefix.length,
    node: kind === 'type' ? declaration.type : declaration.type.members[0],
  };
};

/**
 * Whether the head's text of a type or signature equals the baseline's, or only adds defaulted
 * type parameters to a generic signature: the baseline's type parameters come first, unchanged but
 * for a new default, and each new one has a default and reads as it. `generics` maps the names of
 * generic types of each side to their type parameters, to drop the type arguments the
 * substitution leaves equal to a default (`FactoryConfig<T, C, C>` reads as `FactoryConfig<T, C>`
 * when its new third parameter defaults to the second).
 */
function sameText(before, after, kind, generics) {
  if (before === after) return true;

  const [b, a] = [parse(before, kind), parse(after, kind)];

  if (b === undefined || a === undefined || b.node.kind !== a.node.kind) return false;

  const parametersBefore = b.node.typeParameters ?? [];
  const parametersAfter = a.node.typeParameters ?? [];

  if (parametersAfter.length === 0 || parametersAfter.length < parametersBefore.length)
    return false;

  const text = (parsed, node) => node?.getText(parsed.source);
  const kept = parametersBefore.every(
    (parameter, index) =>
      parameter.name.text === parametersAfter[index].name.text &&
      text(b, parameter.constraint) === text(a, parametersAfter[index].constraint) &&
      (parameter.default === undefined ||
        text(b, parameter.default) === text(a, parametersAfter[index].default))
  );
  const added = parametersAfter.slice(parametersBefore.length);

  if (kept === false || added.some((parameter) => parameter.default === undefined)) return false;

  const env = new Map();

  for (const parameter of added) {
    env.set(
      parameter.name.text,
      wrap(rewrite(text(a, parameter.default), 'type', { env, generics: generics.head }))
    );
  }

  // The text without its type parameter list.
  const rest = (parsed, list) => {
    const full = parsed.source.text.slice(parsed.offset, parsed.node.getEnd());
    const open = full.lastIndexOf('<', list.pos - parsed.offset);
    const close = full.indexOf('>', list.end - parsed.offset);

    return open < 0 ? full : `${full.slice(0, open)}${full.slice(close + 1)}`;
  };
  const restBefore = parametersBefore.length === 0 ? before : rest(b, b.node.typeParameters);

  return (
    rewrite(restBefore, kind, { generics: generics.baseline }) ===
    rewrite(rest(a, a.node.typeParameters), kind, { env, generics: generics.head })
  );
}

const formatMember = (name, { optional, readonly, type }) =>
  `${readonly === true ? 'readonly ' : ''}${name}${optional ? '?' : ''}: ${type}`;

/**
 * The differences between two surfaces under the additions-tolerant policy: `failures` (each
 * `{ key, lines }`) and `additions` (keys and members only the head has).
 */
function compareSurfaces(baseline, head) {
  const failures = [];
  const additions = [];
  const genericsOf = (surface) =>
    new Map(
      [...surface]
        .filter(([key]) => key.startsWith('generic '))
        .map(([key, entry]) => [key.slice('generic '.length), entry.parameters])
    );
  const generics = { baseline: genericsOf(baseline), head: genericsOf(head) };
  const same = (before, after, kind = 'type') => sameText(before, after, kind, generics);

  for (const [key, before] of baseline) {
    const after = head.get(key);

    if (after === undefined) {
      failures.push({ key, lines: ['removed'] });
      continue;
    }

    const lines = [];
    const parametersBefore = before.parameters ?? [];
    const parametersAfter = after.parameters ?? [];
    const printParameter = (p) =>
      `${p.name}${p.constraint === undefined ? '' : ` extends ${p.constraint}`}${p.default === undefined ? '' : ` = ${p.default}`}`;

    parametersBefore.forEach((parameter, index) => {
      const next = parametersAfter[index];
      // A type parameter that gains a default only lets a reference leave it out.
      const kept =
        next !== undefined &&
        (printParameter(next) === printParameter(parameter) ||
          (parameter.default === undefined &&
            printParameter({ ...next, default: undefined }) === printParameter(parameter)));

      if (kept === false) {
        lines.push(
          `type parameter ${index}: ${printParameter(parameter)} → ${next === undefined ? '(removed)' : printParameter(next)}`
        );
      }
    });
    for (const parameter of parametersAfter.slice(parametersBefore.length)) {
      if (parameter.default === undefined) {
        lines.push(`new type parameter without a default: ${printParameter(parameter)}`);
      } else {
        additions.push(`${key}: type parameter ${printParameter(parameter)}`);
      }
    }

    // A structured type's body prints its members, compared one by one below; a generic
    // declaration's body is its name and parameters, compared above.
    if (
      before.structured === false &&
      key.startsWith('generic ') === false &&
      same(before.body, after.body) === false
    ) {
      lines.push(`- ${before.body}`, `+ ${after.body}`);
    }

    for (const [name, member] of before.members) {
      const next = after.members.get(name);

      if (next === undefined) lines.push(`- ${formatMember(name, member)}`, '+ (removed)');
      else if (
        next.optional !== member.optional ||
        next.readonly !== member.readonly ||
        same(member.type, next.type) === false
      ) {
        lines.push(`- ${formatMember(name, member)}`, `+ ${formatMember(name, next)}`);
      }
    }
    for (const [name, member] of after.members) {
      if (before.members.has(name)) continue;
      if (member.optional === false) {
        lines.push(`+ ${formatMember(name, member)} (new required member)`);
      } else if (before.indexes.string === 'any' && member.type !== 'any') {
        // Next to `[key: string]: any`, a read of this name was `any` (`strapi.config.server`): the
        // member gives it a type, as a changed member does.
        // TODO @Nico a member added next to an index signature of another type also changes the
        // read of its name (the index type to the member's, with `undefined`): not reported.
        lines.push(
          `- [string]: any`,
          `+ ${formatMember(name, member)} (new member next to the any index signature)`
        );
      } else {
        additions.push(`${key}: ${formatMember(name, member)}`);
      }
    }

    for (const kind of ['calls', 'constructs']) {
      const equal =
        before[kind].length === after[kind].length &&
        before[kind].every((signature, index) => same(signature, after[kind][index], 'signature'));

      if (equal === false) {
        lines.push(...before[kind].map((s) => `- ${kind === 'calls' ? 'call' : 'new'} ${s}`));
        lines.push(...after[kind].map((s) => `+ ${kind === 'calls' ? 'call' : 'new'} ${s}`));
      }
    }

    for (const kind of ['string', 'number']) {
      if (before.indexes[kind] !== after.indexes[kind]) {
        lines.push(
          `- [${kind}]: ${before.indexes[kind] ?? '(none)'}`,
          `+ [${kind}]: ${after.indexes[kind] ?? '(none)'}`
        );
      }
    }

    if (lines.length > 0) failures.push({ key, lines });
  }

  for (const key of head.keys()) {
    if (baseline.has(key) === false) additions.push(key);
  }

  return { failures, additions };
}

// The surface as text, for `--out`.
function surfaceText(surface) {
  const lines = [];

  for (const [key, entry] of surface) {
    lines.push(key, `  = ${entry.body}`);
    for (const parameter of entry.parameters ?? []) {
      lines.push(
        `  <${parameter.name}${parameter.constraint === undefined ? '' : ` extends ${parameter.constraint}`}${parameter.default === undefined ? '' : ` = ${parameter.default}`}>`
      );
    }
    for (const [name, member] of entry.members) lines.push(`  ${formatMember(name, member)}`);
    for (const call of entry.calls) lines.push(`  call ${call}`);
    for (const construct of entry.constructs) lines.push(`  new ${construct}`);
    for (const kind of ['string', 'number']) {
      if (entry.indexes[kind] !== undefined) lines.push(`  [${kind}]: ${entry.indexes[kind]}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function checkSurfaceParity(baselineFolder) {
  // Real path: the baseline's own imports resolve through real paths (macOS `/var` is `/private/var`).
  const baseline = fs.realpathSync(baselineFolder);
  const { probes, preferred } = probesOf(baseline);
  const before = collect(baseline, probes, { baseline, preferred });
  const after = collect(repository, probes, { baseline: undefined, preferred });
  const { failures, additions } = compareSurfaces(before.surface, after.surface);
  // A probe the merge base cannot compile (a generic export whose constraints depend on each
  // other in a way the probe cannot express) is not checked; one only the head cannot compile is a
  // removed or changed export.
  const unchecked = [...before.errors.keys()];
  const broken = [...after.errors].filter(([key]) => before.errors.has(key) === false);

  return { probes, before, after, failures, additions, unchecked, broken };
}

function main() {
  const started = Date.now();
  const values = parseOptions({
    out: { type: 'string' },
    verbose: { type: 'boolean', default: false },
  });
  const { directory, description } = resolveBaseline(values);
  const { probes, before, after, failures, additions, unchecked, broken } =
    checkSurfaceParity(directory);
  const seconds = Math.round((Date.now() - started) / 100) / 10;

  console.log(`Baseline: ${description}`);
  console.log(
    `${probes.length} exports probed; ${before.surface.size} entries (baseline), ` +
      `${after.surface.size} (head); ${additions.length} additions; ${seconds}s`
  );

  if (values.out !== undefined) {
    fs.mkdirSync(values.out, { recursive: true });
    fs.writeFileSync(path.join(values.out, 'baseline.txt'), surfaceText(before.surface));
    fs.writeFileSync(path.join(values.out, 'head.txt'), surfaceText(after.surface));
    console.log(`Surfaces written to ${values.out}`);
  }
  for (const key of unchecked)
    console.log(`not checked (the baseline cannot compile its probe): ${key}`);
  if (values.verbose) for (const addition of additions) console.log(`added: ${addition}`);
  for (const flag of [before, after]) {
    assert.equal(
      flag.truncated,
      false,
      `More than ${MAX_NAMED_TYPES} named types: raise the limit`
    );
  }

  if (failures.length === 0 && broken.length === 0) {
    console.log('Strict-off surface parity holds: the head only adds to the baseline.');
    return;
  }

  for (const [key, message] of broken) console.error(`BROKEN export ${key}\n  ${message}`);
  for (const { key, lines } of failures) console.error(`CHANGED ${key}\n  ${lines.join('\n  ')}`);
  console.error(
    `\nStrict-off surface parity broken: ${failures.length + broken.length} change(s). With strict ` +
      'types off, an exported type of the baseline may only gain exports, optional members and ' +
      'defaulted type parameters: keep the baseline type on the strict-off side (gate the new one ' +
      'with IsStrict).'
  );
  process.exitCode = 1;
}

module.exports = {
  wrap,
  unwrap,
  trimDefaults,
  checkSurfaceParity,
  compareSurfaces,
  createPrinter,
  exportsOf,
  probesOf,
  rewrite,
  sameText,
  surfaceOf,
};

if (require.main === module) main();
