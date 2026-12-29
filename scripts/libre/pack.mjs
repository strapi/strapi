/**
 * Packs the published packages of this repo as `@yan-ad/libre-*` tarballs. Run `bun run build` first.
 *
 *   node scripts/libre/pack.mjs <out-dir>
 *
 * Each package depends on the others through `npm:` aliases, so they still install under their
 * `@strapi/*` names, and apps and plugins import them unchanged.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.resolve(process.argv[2] ?? path.join(root, 'libre-packages'));

const packages = new Map(
  fs
    .globSync('packages/*/*/package.json', { cwd: root })
    .map((file) => {
      const dir = path.join(root, path.dirname(file));
      return { dir, manifest: JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')) };
    })
    .filter(({ manifest }) => !manifest.private && manifest.name.startsWith('@strapi/'))
    .map((pkg) => [pkg.manifest.name, pkg])
);

const toLibreName = (name) => name.replace('@strapi/', '@yan-ad/libre-');

const aliasDependencies = (dependencies = {}) =>
  Object.fromEntries(
    Object.entries(dependencies).map(([name, range]) => {
      const pkg = packages.get(name);
      return [name, pkg ? `npm:${toLibreName(name)}@${pkg.manifest.version}` : range];
    })
  );

fs.mkdirSync(outDir, { recursive: true });
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'libre-pack-'));

try {
  for (const [name, { dir, manifest }] of packages) {
    if (!fs.existsSync(path.join(dir, 'dist'))) {
      throw new Error(`${name} is not built. Run "bun run build" first`);
    }

    const stage = path.join(staging, name.replace('@strapi/', ''));
    // npm always packs the README and the license. Without `files` it packs the whole folder, minus
    // what the copied `.npmignore` lists
    const files = manifest.files
      ? [...manifest.files, 'README.md', 'LICENSE']
      : fs.readdirSync(dir).filter((entry) => entry !== 'node_modules');

    fs.mkdirSync(stage);
    for (const file of files.filter((entry) => fs.existsSync(path.join(dir, entry)))) {
      fs.cpSync(path.join(dir, file), path.join(stage, file), { recursive: true });
    }

    const { devDependencies: _dev, scripts: _scripts, ...published } = manifest;
    fs.writeFileSync(
      path.join(stage, 'package.json'),
      JSON.stringify(
        {
          ...published,
          name: toLibreName(name),
          repository: {
            type: 'git',
            url: 'git+https://github.com/yan-ad/libre-strapi.git',
            directory: path.relative(root, dir),
          },
          dependencies: aliasDependencies(manifest.dependencies),
        },
        null,
        2
      )
    );

    execFileSync('npm', ['pack', '--silent', '--pack-destination', outDir], { cwd: stage });
    console.log(`${toLibreName(name)}@${manifest.version}`);
  }
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
