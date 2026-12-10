'use strict';

// Self-tests of the baseline folder helpers, over small checkouts written to a temporary folder.
// No build needed.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const { fillFromCheckout, isBuilt } = require('./base.cjs');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strict-off-base-test-')));

after(() => fs.rmSync(root, { recursive: true, force: true }));

// A built checkout: `@strapi/types` with a declaration, and the generators unless `generators` is
// false.
const writeCheckout = (name, { generators = true } = {}) => {
  const checkout = path.join(root, name);
  const files = {
    'packages/core/types/package.json': JSON.stringify({ name: '@strapi/types' }),
    'packages/core/types/dist/index.d.ts': 'export type Service = { [key: string]: any };\n',
    ...(generators
      ? {
          'packages/utils/typescript/package.json': JSON.stringify({
            name: '@strapi/typescript-utils',
          }),
          'packages/utils/typescript/dist/index.js': 'module.exports = {};\n',
        }
      : {}),
  };

  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
    fs.writeFileSync(path.join(checkout, file), text);
  }

  return checkout;
};

test('an interrupted fill leaves a folder that the next fill replaces', () => {
  const directory = path.join(root, 'baseline');

  // Without the generators, the copy throws partway.
  assert.throws(() =>
    fillFromCheckout(writeCheckout('broken', { generators: false }), directory, 'a1')
  );
  assert.equal(isBuilt(directory, 'a1'), false);

  fillFromCheckout(writeCheckout('built'), directory, 'a1');

  assert.equal(isBuilt(directory, 'a1'), true);
  assert.ok(fs.existsSync(path.join(directory, 'node_modules/@strapi/types/dist/index.d.ts')));
});

test('a fill never replaces a folder it did not create', () => {
  const directory = path.join(root, 'unrelated');

  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'notes.txt'), 'keep me\n');

  assert.throws(() => fillFromCheckout(writeCheckout('other'), directory, 'b2'), /not empty/);
  assert.ok(fs.existsSync(path.join(directory, 'notes.txt')));
});
