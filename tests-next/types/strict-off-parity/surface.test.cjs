'use strict';

// Self-tests of the strict-off surface check: the canonical text, the additions-tolerant
// comparison, and the printer over small checkouts written to a temporary folder. No build needed.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, describe, test } = require('node:test');
const ts = require('typescript');

const {
  compareSurfaces,
  createPrinter,
  exportsOf,
  rewrite,
  sameText,
  surfaceOf,
  trimDefaults,
  unwrap,
  wrap,
} = require('./surface.cjs');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strict-off-surface-test-')));

after(() => fs.rmSync(root, { recursive: true, force: true }));

describe('rewrite', () => {
  test('sorts union members', () => {
    assert.equal(rewrite('{ a: "b" | "a"; } | string', 'type'), 'string | { a: "a" | "b"; }');
  });

  test('drops the trailing type arguments that equal their default', () => {
    const generics = new Map([
      ['Config', [{ name: 'T' }, { name: 'C', default: 'Base<T>' }, { name: 'S', default: 'C' }]],
    ]);

    assert.equal(rewrite('Config<A, Base<A>, Base<A>>', 'type', { generics }), 'Config<A>');
    assert.equal(rewrite('Config<A, B, B>', 'type', { generics }), 'Config<A, B>');
    assert.equal(rewrite('Config<A, B, C>', 'type', { generics }), 'Config<A, B, C>');
  });
});

describe('wrap', () => {
  test('parenthesizes a type that is not a single reference', () => {
    assert.equal(wrap('A<X> | B<Y>'), '(A<X> | B<Y>)');
    assert.equal(wrap('A<X> & B'), '(A<X> & B)');
    assert.equal(wrap('keyof A'), '(keyof A)');
    assert.equal(wrap('(a: A) => B<C>'), '((a: A) => B<C>)');
  });

  test('keeps a reference, an array, a keyword and a literal as they are', () => {
    assert.equal(wrap('Core.Config<A | B, C>'), 'Core.Config<A | B, C>');
    assert.equal(wrap('A<X>[]'), 'A<X>[]');
    assert.equal(wrap('string'), 'string');
    assert.equal(wrap("'a'"), "'a'");
  });

  test('unwrap removes only the parentheses around the whole type', () => {
    assert.equal(unwrap('(A<X> | B<Y>)'), 'A<X> | B<Y>');
    assert.equal(unwrap('(A) | (B)'), '(A) | (B)');
  });

  test('a union argument keeps its meaning in a substituted default', () => {
    // `U` defaults to `keyof T`: with `T` bound to a union, the default reads `keyof (A | B)`.
    const parameters = [{ name: 'T' }, { name: 'U', default: 'keyof T' }];

    assert.deepEqual(trimDefaults(['A | B', 'keyof (A | B)'], parameters), ['A | B']);
    assert.deepEqual(trimDefaults(['A | B', 'keyof A | B'], parameters), ['A | B', 'keyof A | B']);
  });
});

describe('sameText', () => {
  const generics = {
    baseline: new Map([['Config', [{ name: 'T' }, { name: 'C' }]]]),
    head: new Map([['Config', [{ name: 'T' }, { name: 'C' }, { name: 'S', default: 'C' }]]]),
  };
  const before = '<T extends Uid, C extends Base<T>>(uid: T, config?: Config<T, C>): C';

  test('accepts a new defaulted type parameter and a new default', () => {
    const head =
      '<T extends Uid, C extends Base<T> = Base<T>, S = C>(uid: T, config?: Config<T, C, S>): C';

    assert.equal(sameText(before, head, 'signature', generics), true);
  });

  test('rejects a new type parameter without a default', () => {
    const head = '<T extends Uid, C extends Base<T>, S>(uid: T, config?: Config<T, C, S>): C';

    assert.equal(sameText(before, head, 'signature', generics), false);
  });

  test('rejects a changed constraint or a changed parameter', () => {
    assert.equal(
      sameText(
        before,
        '<T extends Other, C extends Base<T>>(uid: T, config?: Config<T, C>): C',
        'signature',
        generics
      ),
      false
    );
    assert.equal(
      sameText(
        before,
        '<T extends Uid, C extends Base<T>>(uid: T, config: Config<T, C>): C',
        'signature',
        generics
      ),
      false
    );
  });
});

describe('compareSurfaces', () => {
  const entry = (members = {}, extra = {}) => ({
    body: undefined,
    structured: true,
    members: new Map(
      Object.entries(members).map(([name, type]) => [
        name.replace('?', ''),
        { optional: name.endsWith('?'), type },
      ])
    ),
    calls: [],
    constructs: [],
    indexes: {},
    ...extra,
  });
  const compare = (before, after) =>
    compareSurfaces(new Map(Object.entries(before)), new Map(Object.entries(after)));

  test('accepts a new export and a new optional member', () => {
    const { failures, additions } = compare(
      { 'export A': entry({ a: 'string' }) },
      { 'export A': entry({ a: 'string', 'b?': 'number' }), 'export B': entry() }
    );

    assert.deepEqual(failures, []);
    assert.deepEqual(additions, ['export A: b?: number', 'export B']);
  });

  test('rejects a removed export or member, a changed member and a new required member', () => {
    const { failures } = compare(
      {
        'export Removed': entry(),
        'export A': entry({ a: 'any', b: 'string', 'c?': 'string' }),
      },
      { 'export A': entry({ a: 'unknown', c: 'string', d: 'number' }) }
    );

    assert.deepEqual(failures, [
      { key: 'export Removed', lines: ['removed'] },
      {
        key: 'export A',
        lines: [
          '- a: any',
          '+ a: unknown',
          '- b: string',
          '+ (removed)',
          '- c?: string',
          '+ c: string',
          '+ d: number (new required member)',
        ],
      },
    ]);
  });

  test('accepts a new defaulted type parameter of a generic type, not a new required one', () => {
    const generic = (...parameters) => entry({}, { parameters });
    const { failures, additions } = compare(
      { 'generic G': generic({ name: 'T' }), 'generic H': generic({ name: 'T' }) },
      {
        'generic G': generic({ name: 'T' }, { name: 'U', default: 'T' }),
        'generic H': generic({ name: 'T' }, { name: 'U' }),
      }
    );

    assert.deepEqual(additions, ['generic G: type parameter U = T']);
    assert.deepEqual(failures, [
      { key: 'generic H', lines: ['new type parameter without a default: U'] },
    ]);
  });
});

describe('the printer', () => {
  // A checkout whose `Service` is declared in `file`, re-exported by the entry, with a type the
  // entry does not export.
  const write = (name, file) => {
    const checkout = path.join(root, name);
    const files = {
      [`packages/core/types/${file}.ts`]: 'export interface Service { run(): void }\n',
      'packages/core/types/hidden.ts': 'export interface Hidden { value: any }\n',
      'packages/core/types/index.ts': [
        `import type { Service } from './${file}';`,
        "import type { Hidden } from './hidden';",
        'export type { Service };',
        'export interface Holder { service: Service; hidden: Hidden }',
        '',
      ].join('\n'),
      'probe.ts':
        "import type * as BS from './packages/core/types/index';\nexport type P0 = BS.Holder;\n",
    };

    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
      fs.writeFileSync(path.join(checkout, file), text);
    }

    const program = ts.createProgram({
      rootNames: [path.join(checkout, 'probe.ts')],
      options: { noEmit: true, strict: true, types: [], module: ts.ModuleKind.CommonJS },
    });
    const checker = program.getTypeChecker();
    const entry = program.getSourceFile(path.join(checkout, 'packages/core/types/index.ts'));
    const { paths } = exportsOf(checker, checker.getSymbolAtLocation(entry));
    const printer = createPrinter(program, checkout, { exportPaths: paths });

    return surfaceOf(program, path.join(checkout, 'probe.ts'), [{ path: 'Holder' }], printer)
      .surface;
  };

  test('names an exported type by its export path, whatever file declares it', () => {
    const before = write('baseline', 'service');
    const head = write('head', 'service-shape');

    assert.equal(before.get('export Holder').members.get('service').type, 'Service');
    assert.deepEqual(compareSurfaces(before, head).failures, []);
  });

  test('names a type no entry exports by its file', () => {
    const surface = write('internal', 'service');

    assert.equal(
      surface.get('export Holder').members.get('hidden').type,
      '<packages/core/types/hidden>.Hidden'
    );
  });
});
