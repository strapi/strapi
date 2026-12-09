'use strict';

// Self-tests of the strict-off parity runner, over small checkouts written to a temporary folder.
// They need no build.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, describe, test } = require('node:test');
const ts = require('typescript');

const { dumpSurface, formatDiagnostics } = require('./run.cjs');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strict-off-parity-test-')));

after(() => fs.rmSync(root, { recursive: true, force: true }));

/**
 * Writes one application, `<root>/<appName>`, that reads a type of a checkout at
 * `<root>/<checkoutName>`. The checkouts are named to sort before and after the application, so
 * that absolute paths order the checkout's types and the application's differently.
 */
const write = (checkoutName, appName, { errors = false } = {}) => {
  const checkout = path.join(root, checkoutName);
  const app = path.join(root, appName);
  const files = {
    [path.join(checkout, 'packages/core/types/index.ts')]:
      `export interface Core { name: string }\n${errors ? 'export const broken: number = "core";\n' : ''}`,
    [path.join(app, 'types/generated/schema.ts')]:
      `export interface Schema { id: number }\n${errors ? 'export const broken: number = "app";\n' : ''}`,
    [path.join(app, 'probes/surface-core.ts')]: [
      `import type { Core } from '${path.relative(path.join(app, 'probes'), path.join(checkout, 'packages/core/types'))}';`,
      `import type { Schema } from '../types/generated/schema';`,
      'export type Probe = { core: Core; schema: Schema };',
      '',
    ].join('\n'),
  };

  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  const program = ts.createProgram({
    rootNames: Object.keys(files),
    options: {
      noEmit: true,
      strict: true,
      types: [],
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.Node10,
    },
  });

  return { checkout, app, program };
};

describe('a baseline at another path', () => {
  const checkoutFirst = write('a-checkout', 'm-app', { errors: true });
  const checkoutLast = write('z-checkout', 'n-app', { errors: true });

  test('prints the same surface', () => {
    const dump = ({ checkout, app, program }) =>
      dumpSurface(ts, program, checkout, app, 'surface-core').text;

    const text = dump(checkoutFirst);

    assert.match(text, /type "<checkout>\/packages\/core\/types\/index"\.Core/);
    assert.match(text, /type "<app>\/types\/generated\/schema"\.Schema/);
    assert.equal(dump(checkoutLast), text);
  });

  test('prints the same diagnostics', () => {
    const format = ({ checkout, app, program }) => formatDiagnostics(ts, program, checkout, app);

    const text = format(checkoutFirst);

    assert.equal(text.split('\n').length, 2);
    assert.equal(format(checkoutLast), text);
  });
});
