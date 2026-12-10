'use strict';

// Strict-off parity with the merge base: runs the four checks against one baseline.
//   - any.cjs: every exported any of the merge base is still any;
//   - surface.cjs: the exported types only gain exports, optional members and defaulted type
//     parameters;
//   - typegen.cjs: type generation writes the same files;
//   - fixtures.cjs: the strict-off parity fixtures compile against the merge base.
// Build the head checkout first.
//
// Usage: node tests-next/types/strict-off-parity/run.cjs [--build-base] [--base-ref <ref>]
//          [--base-dir <dir>] | [--baseline <checkout>]
// The baseline options are base.cjs's: `yarn test:types:strict-off --build-base` builds the merge
// base once (outside the repository) and reuses it until the merge base changes.

const childProcess = require('node:child_process');
const path = require('node:path');

const { parseOptions, resolveBaseline } = require('./base.cjs');

const CHECKS = ['any.cjs', 'surface.cjs', 'typegen.cjs', 'fixtures.cjs'];

const { directory, description } = resolveBaseline(parseOptions());
const failed = [];

console.log(`Baseline: ${description}\n`);

for (const check of CHECKS) {
  const result = childProcess.spawnSync(
    process.execPath,
    [path.join(__dirname, check), '--baseline', directory],
    { stdio: 'inherit' }
  );

  if (result.status !== 0) failed.push(check);
  console.log('');
}

if (failed.length > 0) {
  console.error(`Strict-off parity broken: ${failed.join(', ')} failed.`);
  process.exitCode = 1;
}
