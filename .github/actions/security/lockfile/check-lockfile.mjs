/**
 * Fail when a package in bun.lock does not come from the npm registry, or has no integrity hash.
 *
 * Bun writes an npm package as `["name@version", registry, info, integrity]`, where `registry` is
 * empty for the default one. A workspace is `["name@workspace:path"]`. Git, tarball and file
 * dependencies have other shapes, and this repo uses none.
 */
import fs from 'node:fs';

const file = process.argv[2] ?? 'bun.lock';

// bun.lock is JSON with trailing commas
const { packages } = JSON.parse(fs.readFileSync(file, 'utf8').replace(/,(?=\s*[}\]])/g, ''));

const problems = [];
let count = 0;

for (const [key, [id, registry, , integrity]] of Object.entries(packages)) {
  if (/^(@[^/]+\/)?[^@]+@workspace:/.test(id)) {
    continue;
  }
  count += 1;
  if (!/^(@[^/]+\/)?[^@/]+@\d+\.\d+\.\d+/.test(id)) {
    problems.push(`${key}: ${id} is not a version from the registry`);
  } else if (registry !== '' && !registry?.startsWith('https://registry.npmjs.org/')) {
    problems.push(`${key}: ${id} comes from ${registry}`);
  } else if (!integrity?.startsWith('sha512-')) {
    problems.push(`${key}: ${id} has no sha512 integrity hash`);
  }
}

if (count === 0) {
  problems.push(`No packages found in ${file}`);
}

if (problems.length > 0) {
  console.error(`Problems in ${file}:`);
  problems.forEach((line) => console.error(`  ${line}`));
  process.exit(1);
}

console.log(`${count} packages in ${file} come from the npm registry.`);
