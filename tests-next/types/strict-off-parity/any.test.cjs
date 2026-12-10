'use strict';

// Self-tests of the strict-off any check: where it finds `any` positions, over a small program
// written to a temporary folder. No build needed.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');
const ts = require('typescript');

const { anyPositions } = require('./any.cjs');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strict-off-any-test-')));

after(() => fs.rmSync(root, { recursive: true, force: true }));

test('finds the any positions of members, optional members, signatures, index signatures and intersections', () => {
  const surface = path.join(root, 'packages/core/types');
  const file = path.join(surface, 'index.ts');

  fs.mkdirSync(surface, { recursive: true });
  fs.writeFileSync(
    file,
    [
      'export interface Strapi {',
      '  app: any;',
      '  options?: { foo: any };',
      '  setup?(plugin: any): void;',
      '  nullable: { bar: any } | null;',
      '  hook(name: string): any;',
      '  register(plugin: any, options: { force: boolean }): void;',
      '  config: Record<string, any>;',
      '  either: string | any;',
      '  maybe: { value: any } | undefined;',
      '  typed: string;',
      '  mixed: { left: any } & { right: number };',
      '}',
      '',
    ].join('\n')
  );

  const program = ts.createProgram({
    rootNames: [file],
    options: { noEmit: true, strict: true, types: [] },
  });
  const checker = program.getTypeChecker();
  const symbol = checker
    .getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file)))
    .find((exported) => exported.name === 'Strapi');

  assert.deepEqual(
    anyPositions(checker, checker.getDeclaredTypeOfSymbol(symbol), 'S', [surface + path.sep]),
    [
      'S["app"]',
      // Optional and nullable members are walked through `NonNullable<>`.
      'NonNullable<S["options"]>["foo"]',
      'Parameters<NonNullable<S["setup"]>>[0]',
      'NonNullable<S["nullable"]>["bar"]',
      'ReturnType<S["hook"]>',
      'Parameters<S["register"]>[0]',
      // `Record` is declared outside the surface: only its index signature is walked.
      'S["config"][string]',
      // `string | any` is `any`; a union is not walked further.
      'S["either"]',
      'NonNullable<S["maybe"]>["value"]',
      'S["mixed"]["left"]',
    ]
  );
});
