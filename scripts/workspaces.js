'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/**
 * The workspaces of this repo, from the `workspaces` globs of the root package.json.
 *
 * @param {{ private?: boolean }} [options] - `private: false` leaves out the packages that are never published
 * @returns {{ name: string, location: string }[]} `location` is relative to the repo root
 */
const listWorkspaces = ({ private: includePrivate = true } = {}) => {
  const { workspaces } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  return fs
    .globSync(
      workspaces.map((pattern) => `${pattern}/package.json`),
      { cwd: ROOT, exclude: (file) => String(file).includes('node_modules') }
    )
    .sort()
    .map((file) => ({
      location: path.dirname(file).split(path.sep).join('/'),
      pkg: JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')),
    }))
    .filter(({ pkg }) => includePrivate || !pkg.private)
    .map(({ location, pkg }) => ({ name: pkg.name, location }));
};

module.exports = { listWorkspaces };
