'use strict';

// Builds the declarations of the workspace in the current directory (`build:types`), for the merge
// base build of base.cjs. A workspace without declarations, such as a shared config, is skipped.

const childProcess = require('node:child_process');
const path = require('node:path');

const { scripts = {} } = require(path.join(process.cwd(), 'package.json'));

if (scripts['build:types'] !== undefined) {
  const result = childProcess.spawnSync('yarn', ['run', 'build:types'], { stdio: 'inherit' });

  process.exitCode = result.status ?? 1;
}
