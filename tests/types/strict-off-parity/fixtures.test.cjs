'use strict';

// Self-tests of the strict-off fixture check: fixtures compile against the `@strapi/strapi` of a
// small baseline folder written to a temporary folder, not against the head's. No build needed.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const { checkFixtureParity } = require('./fixtures.cjs');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strict-off-fixtures-test-')));

after(() => fs.rmSync(root, { recursive: true, force: true }));

// A baseline folder as base.cjs builds it: the declarations of `@strapi/strapi` and its link in
// `node_modules`. `Legacy` is a type the head's `@strapi/strapi` does not export.
const baseline = path.join(root, 'baseline');
const workspace = path.join(baseline, 'packages/core/strapi');

fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
fs.writeFileSync(
  path.join(workspace, 'package.json'),
  JSON.stringify({ name: '@strapi/strapi', types: './dist/index.d.ts' })
);
fs.writeFileSync(
  path.join(workspace, 'dist/index.d.ts'),
  'export interface Legacy { cover: any; title: string }\n'
);
fs.mkdirSync(path.join(baseline, 'node_modules/@strapi'), { recursive: true });
fs.symlinkSync(workspace, path.join(baseline, 'node_modules/@strapi/strapi'), 'dir');

const header = "import type { Legacy } from '@strapi/strapi';\ndeclare const legacy: Legacy;\n";
const fixtures = {
  // Compiles only against the baseline: the head has no `Legacy`.
  'parity-develop.ts': `${header}legacy.cover.anything;\n`,
  // Follows a head that narrowed `cover`: the baseline reports no error on that line.
  'parity-narrowed.ts': `${header}// @ts-expect-error The head narrowed cover.\nlegacy.cover.anything;\n`,
  // Reads a member that only the head would have.
  'parity-addition.ts': `${header}legacy.added;\n`,
};
const check = (names) =>
  checkFixtureParity(baseline, [{ strict: false, names }], (name) => fixtures[name]);

test('compiles a fixture against the declarations of the baseline', () => {
  assert.deepEqual(check(['parity-develop.ts']), [
    { strict: false, names: ['parity-develop.ts'], errors: [] },
  ]);
});

test('reports an expected error that the baseline does not report, and a type only the head has', () => {
  const [{ errors }] = check(['parity-narrowed.ts', 'parity-addition.ts']);

  assert.deepEqual(errors, [
    "parity-addition.ts(3,8): error TS2339: Property 'added' does not exist on type 'Legacy'.",
    "parity-narrowed.ts(3,1): error TS2578: Unused '@ts-expect-error' directive.",
  ]);
});
