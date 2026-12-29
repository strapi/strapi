'use strict';

const { join } = require('path');
const execa = require('execa');
const { listWorkspaces } = require('./workspaces');

async function run() {
  const packagesDirs = listWorkspaces({ private: false }).map(({ location }) => location);

  await Promise.all(
    packagesDirs.map(async (dir) => {
      await execa('npx', ['yalc', 'push', '--no-scripts', dir], {
        stdio: 'inherit',
        cwd: join(__dirname, '..'),
      });
    })
  );
}

run().catch((err) => console.error(err));
