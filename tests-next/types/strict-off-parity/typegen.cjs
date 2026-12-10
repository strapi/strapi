'use strict';

// Strict-off type generation parity: with strict types off, `strapi ts:generate-types` writes what
// the merge base writes.
//
// Both checkouts' `@strapi/typescript-utils` generators run on the same registered schemas
// (`typegen/schemas.json`: the content types and components of a Strapi application as
// `strapi.contentTypes` and `strapi.components` hold them after register, the admin, upload, i18n,
// review workflows and content releases ones included), with the artifacts
// `strapi ts:generate-types` passes when `typescript.strictTypes` is off. No application boots.
// The files written to `types/generated` must be the same, byte for byte.
//
// Usage: node tests-next/types/strict-off-parity/typegen.cjs [baseline options of base.cjs]
//          [--out <dir>]
// `--out` keeps the generated files of both checkouts.

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { GENERATORS, parseOptions, repository, resolveBaseline } = require('./base.cjs');

const schemas = path.join(__dirname, 'typegen/schemas.json');

// The artifacts `strapi ts:generate-types` passes without `typescript.strictTypes`
// (`getTypeArtifacts`, pinned by `packages/core/strapi/src/cli/utils/__tests__/typescript-artifacts.test.ts`).
// The strict ones are `false`: the generators remove a file left by a run with the flag on. A
// generator that does not know an artifact skips it.
const STRICT_OFF_ARTIFACTS = {
  contentTypes: true,
  components: true,
  plugins: false,
  services: false,
  controllers: false,
  policies: false,
  middlewares: false,
  strict: false,
};
// The files these artifacts write, at least.
const GENERATED = ['components.d.ts', 'contentTypes.d.ts'];

// A baseline folder holds no third-party package: links the generators' missing dependencies
// (TypeScript, Prettier…) to the head's, so that `require` and `import()` both find them.
function linkDependencies(checkout) {
  if (checkout === repository) return;

  const manifest = JSON.parse(
    fs.readFileSync(path.join(checkout, GENERATORS.directory, 'package.json'), 'utf8')
  );

  for (const name of Object.keys(manifest.dependencies ?? {})) {
    const link = path.join(checkout, 'node_modules', name);
    const stats = fs.lstatSync(link, { throwIfNoEntry: false });

    // A package the checkout installed is kept; a link, possibly restored from a cache made in
    // another folder, is made again.
    if (stats?.isSymbolicLink() === false) continue;

    fs.rmSync(link, { force: true });
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(repository, 'node_modules', name), link, 'dir');
  }
}

// The files a checkout's generators write for the fixed schemas, by name.
function generate(checkout, directory, artifacts) {
  const app = path.join(directory, 'app');

  fs.mkdirSync(app, { recursive: true });

  const result = childProcess.spawnSync(
    process.execPath,
    [
      path.join(__dirname, 'typegen/generate.cjs'),
      path.join(checkout, GENERATORS.directory),
      schemas,
      app,
      JSON.stringify(artifacts),
    ],
    {
      encoding: 'utf8',
      timeout: 120_000,
    }
  );

  assert.equal(
    result.status,
    0,
    `Type generation failed in ${checkout}:\n${result.stdout}\n${result.stderr}`
  );

  const generated = path.join(app, 'types/generated');
  const files = Object.fromEntries(
    fs
      .readdirSync(generated)
      .sort()
      .map((name) => [name, fs.readFileSync(path.join(generated, name), 'utf8')])
  );

  // Two runs that write nothing would compare equal.
  for (const name of GENERATED) {
    assert.ok(Object.hasOwn(files, name), `Type generation wrote no ${name} in ${checkout}`);
  }

  return files;
}

function checkTypegenParity(baseline, out) {
  const artifacts = STRICT_OFF_ARTIFACTS;
  const directory = out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'strict-off-typegen-'));

  linkDependencies(baseline);

  try {
    const before = generate(baseline, path.join(directory, 'baseline'), artifacts);
    const after = generate(repository, path.join(directory, 'head'), artifacts);
    const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    const diffs = names
      .filter((name) => before[name] !== after[name])
      .map((name) => {
        const result = childProcess.spawnSync(
          'diff',
          [
            '-uN',
            '--label',
            `baseline/${name}`,
            '--label',
            `head/${name}`,
            path.join(directory, 'baseline/app/types/generated', name),
            path.join(directory, 'head/app/types/generated', name),
          ],
          { encoding: 'utf8', maxBuffer: 1024 * 1024 * 64 }
        );

        return result.stdout;
      });

    return { artifacts, names, diffs };
  } finally {
    if (out === undefined) fs.rmSync(directory, { recursive: true, force: true });
  }
}

function main() {
  const started = Date.now();
  const values = parseOptions({ out: { type: 'string' } });
  const { directory, description } = resolveBaseline(values);
  const { artifacts, names, diffs } = checkTypegenParity(directory, values.out);
  const enabled = Object.keys(artifacts).filter((name) => artifacts[name] === true);

  console.log(`Baseline: ${description}`);
  console.log(
    `Generated ${names.join(', ')} (artifacts: ${enabled.join(', ')}); ` +
      `${Math.round((Date.now() - started) / 100) / 10}s`
  );

  if (diffs.length === 0) {
    console.log('Strict-off type generation parity holds.');
    return;
  }

  console.error(
    `${diffs.join('\n')}\nStrict-off type generation parity broken: with strict types off, type ` +
      'generation must write what the baseline writes.'
  );
  process.exitCode = 1;
}

module.exports = { checkTypegenParity };

if (require.main === module) main();
