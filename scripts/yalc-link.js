'use strict';

const execa = require('execa');
const { listWorkspaces } = require('./workspaces');

async function run() {
  const packages = listWorkspaces({ private: false }).map(({ name }) => name);

  await execa('npx', ['yalc', 'link', ...packages], { stdio: 'inherit' });
}

run().catch((err) => console.error(err));
