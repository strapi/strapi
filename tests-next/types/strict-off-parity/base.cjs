'use strict';

// The baseline of the strict-off parity checks: the merge base of the branch with develop, built
// outside the repository.
//
// A baseline folder holds only what the checks read from the merge base:
//   - the declarations (`dist/**/*.d.ts`) and manifests of the surface packages `@strapi/types`,
//     `@strapi/core` and `@strapi/strapi`, and of the workspaces their declarations import;
//   - the built `@strapi/typescript-utils`, whose generators the type generation check runs;
//   - `node_modules/@strapi/<name>` links to them.
// Third-party packages resolve from the head checkout (programs.cjs): the checks compare what
// Strapi declares, not a dependency update. The folder is a few megabytes, so CI caches it by merge
// base commit.
//
// Usage: node tests-next/types/strict-off-parity/base.cjs [--build-base] [--base-ref <ref>]
//          [--base-dir <dir>]
// Prints the baseline folder of the merge base of `--base-ref` (default `origin/develop`) and HEAD.
// `--build-base` builds it when `--base-dir` (default `$STRAPI_STRICT_OFF_BASE_DIR`, else a folder
// per commit in the system temporary directory) does not hold it yet: `git archive`, install,
// declaration builds of the surface packages and their dependencies, then the slim copy.

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');

const repository = path.resolve(__dirname, '../../..');

// The packages whose declarations are compared, by workspace folder.
const SURFACE = [
  { name: '@strapi/types', directory: 'packages/core/types' },
  { name: '@strapi/core', directory: 'packages/core/core' },
  { name: '@strapi/strapi', directory: 'packages/core/strapi' },
];
// The type generators of the merge base.
const GENERATORS = { name: '@strapi/typescript-utils', directory: 'packages/utils/typescript' };

// Written in the baseline folder once it is complete: the commit it was built from.
const BUILT_MARKER = '.strict-off-parity-base';

const OPTIONS = {
  baseline: { type: 'string' },
  'base-ref': { type: 'string', default: 'origin/develop' },
  'base-dir': { type: 'string' },
  'build-base': { type: 'boolean', default: false },
};

function git(args, cwd = repository) {
  const result = childProcess.spawnSync('git', args, { cwd, encoding: 'utf8' });

  return { status: result.status, output: result.stdout.trim(), error: result.stderr.trim() };
}

function runStep(label, command, args, cwd, env = process.env) {
  const start = Date.now();
  const result = childProcess.spawnSync(command, args, { cwd, stdio: 'inherit', env });

  assert.equal(result.status, 0, `${label} failed in ${cwd}`);
  console.log(`${label}: ${Math.round((Date.now() - start) / 1000)}s`);
}

function isBuilt(directory, sha) {
  const marker = path.join(directory, BUILT_MARKER);

  return fs.existsSync(marker) === true && fs.readFileSync(marker, 'utf8').trim() === sha;
}

// The workspaces of a checkout that hold a build (`dist`), by package name.
function builtWorkspaces(checkout) {
  return ['packages/core', 'packages/plugins', 'packages/providers', 'packages/utils']
    .flatMap((parent) =>
      fs.existsSync(path.join(checkout, parent))
        ? fs.readdirSync(path.join(checkout, parent)).map((name) => path.join(parent, name))
        : []
    )
    .filter(
      (workspace) =>
        fs.existsSync(path.join(checkout, workspace, 'package.json')) &&
        fs.existsSync(path.join(checkout, workspace, 'dist'))
    )
    .map((workspace) => ({
      name: JSON.parse(fs.readFileSync(path.join(checkout, workspace, 'package.json'), 'utf8'))
        .name,
      directory: workspace,
    }));
}

// Copies what the checks read from a built checkout: the manifest and declarations of each built
// workspace (the surface packages and the dependencies their declarations import), and the whole
// built generators package.
function copySlim(checkout, directory) {
  const workspaces = builtWorkspaces(checkout);

  for (const { directory: workspace } of workspaces) {
    const from = path.join(checkout, workspace);
    const to = path.join(directory, workspace);
    const manifest = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));

    fs.mkdirSync(to, { recursive: true });
    fs.copyFileSync(path.join(from, 'package.json'), path.join(to, 'package.json'));
    fs.cpSync(path.join(from, 'dist'), path.join(to, 'dist'), {
      recursive: true,
      filter: (source) =>
        fs.statSync(source).isDirectory() === true || source.endsWith('.d.ts') === true,
    });

    // Published declaration entries next to `dist`, such as `@strapi/strapi/strict-types`.
    for (const file of manifest.files ?? []) {
      if (file.endsWith('.d.ts') === true && fs.existsSync(path.join(from, file)) === true) {
        fs.copyFileSync(path.join(from, file), path.join(to, file));
      }
    }
  }

  const generators = path.join(checkout, GENERATORS.directory);

  fs.mkdirSync(path.join(directory, GENERATORS.directory), { recursive: true });
  for (const entry of ['package.json', 'dist']) {
    fs.cpSync(path.join(generators, entry), path.join(directory, GENERATORS.directory, entry), {
      recursive: true,
    });
  }

  // Relative links: the folder can move, e.g. when CI restores it from its cache.
  for (const { name, directory: workspace } of workspaces) {
    const link = path.join(directory, 'node_modules', name);

    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(link), path.join(directory, workspace)), link, 'dir');
  }
}

// Extracts the merge base with `git archive` (never a worktree: it stays outside the repository and
// its refs), installs it, builds the declarations of the surface packages and their dependencies and
// the generators, then keeps the slim copy in `directory`.
// A baseline folder sits outside the repository, and only a folder this helper created (a stale or
// interrupted build) is replaced.
function assertBaselineFolder(directory) {
  const inRepository = path.relative(repository, directory).startsWith('..') === false;

  assert.ok(
    inRepository === false,
    `The merge base must be built outside the repository: ${directory}`
  );
  assert.ok(
    fs.existsSync(directory) === false ||
      fs.readdirSync(directory).length === 0 ||
      fs.existsSync(path.join(directory, BUILT_MARKER)) === true,
    `${directory} is not empty and holds no merge base build: remove it or pick another --base-dir`
  );
}

function buildBase(sha, directory) {
  assertBaselineFolder(directory);

  const checkout = `${directory}.checkout`;
  const roots = [...SURFACE, GENERATORS].map(({ name }) => name);

  console.log(`Building the merge base ${sha} in ${directory}`);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.rmSync(checkout, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, BUILT_MARKER), 'building\n');
  fs.mkdirSync(checkout, { recursive: true });

  try {
    runStep(
      'Extract',
      'bash',
      [
        '-o',
        'pipefail',
        '-c',
        'git -C "$1" archive "$2" | tar -x -C "$3"',
        'bash',
        repository,
        sha,
        checkout,
      ],
      checkout
    );
    runStep('Install', 'yarn', ['install', '--mode=skip-build'], checkout);
    // Declarations only: the checks read no JavaScript of the surface packages, and the code
    // bundles (the admin build above all) are most of a full build.
    runStep(
      'Build declarations',
      'yarn',
      [
        'workspaces',
        'foreach',
        '-R',
        '--from',
        `{${roots.join(',')}}`,
        '--topological-dev',
        '-pt',
        'exec',
        process.execPath,
        path.join(__dirname, 'build-declarations.cjs'),
      ],
      checkout
    );
    runStep('Build generators', 'yarn', ['workspace', GENERATORS.name, 'run', 'build'], checkout);

    copySlim(checkout, directory);
    fs.writeFileSync(path.join(directory, BUILT_MARKER), `${sha}\n`);
  } finally {
    fs.rmSync(checkout, { recursive: true, force: true });
  }
}

// Fills a baseline folder from a built checkout of commit `sha`.
function fillFromCheckout(checkout, directory, sha) {
  assertBaselineFolder(directory);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  // Marks the folder as one this helper fills: an interrupted copy is replaced by the next run.
  fs.writeFileSync(path.join(directory, BUILT_MARKER), 'building\n');
  copySlim(checkout, directory);
  fs.writeFileSync(path.join(directory, BUILT_MARKER), `${sha}\n`);
}

/**
 * The baseline to compare with, from the options of a check:
 * - `--baseline <checkout>`: a checkout built by hand, or a baseline folder;
 * - otherwise the merge base of `--base-ref` and HEAD, built in `--base-dir` (`--build-base` builds
 *   it when missing). When HEAD is the merge base, the head checkout is its own baseline.
 * Returns `{ directory, description }`, or throws with the command to run.
 */
function resolveBaseline(values) {
  if (values.baseline !== undefined) {
    assert.ok(
      values['build-base'] === false && values['base-dir'] === undefined,
      '--baseline cannot be combined with --build-base or --base-dir'
    );

    const directory = fs.realpathSync(path.resolve(values.baseline));

    return { directory, description: `the checkout ${directory}` };
  }

  const ref = values['base-ref'];
  const base = git(['merge-base', ref, 'HEAD']);

  assert.equal(
    base.status,
    0,
    `Cannot find the merge base of ${ref} and HEAD in ${repository}, fetch ${ref} first:\n${base.error}`
  );

  const given = values['base-dir'] ?? process.env.STRAPI_STRICT_OFF_BASE_DIR;

  if (base.output === git(['rev-parse', 'HEAD']).output) {
    // On develop, HEAD is the merge base of the next pull requests: with a baseline folder to
    // build, it is filled from the head build, so that CI caches it for them.
    if (values['build-base'] === true && given !== undefined) {
      const directory = path.resolve(given);

      if (isBuilt(directory, base.output) === false) {
        fillFromCheckout(repository, directory, base.output);
      }
    }

    return {
      directory: repository,
      description: `HEAD, the merge base of ${ref} (${base.output}), as its own baseline`,
    };
  }

  const directory = path.resolve(
    given ?? path.join(os.tmpdir(), 'strapi-strict-off-base', base.output)
  );

  if (isBuilt(directory, base.output) === false) {
    assert.ok(
      values['build-base'] === true,
      `The baseline, the merge base ${base.output} of ${ref} and HEAD, is not built in ${directory}.\n` +
        'Build it (outside the repository): node tests-next/types/strict-off-parity/base.cjs --build-base'
    );
    buildBase(base.output, directory);
  }

  return {
    directory: fs.realpathSync(directory),
    description: `the merge base ${base.output} of ${ref} and HEAD, built in ${directory}`,
  };
}

// Parses the baseline options of a check, with its own options.
function parseOptions(options = {}) {
  return parseArgs({ options: { ...OPTIONS, ...options } }).values;
}

module.exports = {
  SURFACE,
  GENERATORS,
  repository,
  builtWorkspaces,
  parseOptions,
  resolveBaseline,
  fillFromCheckout,
  isBuilt,
};

if (require.main === module) {
  const { directory, description } = resolveBaseline(parseOptions());

  console.log(`Baseline: ${description}`);
  console.log(directory);
}
