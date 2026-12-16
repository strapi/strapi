const { ReleaseClient } = require('nx/release');
const { execSync } = require('child_process');
const fs = require('fs');
const yargs = require('yargs');

(async () => {
  const options = await yargs
    .version(false)
    .option('version', {
      description:
        'Explicit version specifier to use, overriding conventional commits if provided.',
      type: 'string',
    })
    .option('preid', {
      description:
        'Specify the prerelease identifier (e.g., beta, alpha, rc) to append to the version when creating a prerelease.',
      type: 'string',
    })
    .option('dryRun', {
      alias: 'd',
      description: 'Run the release process in dry-run mode, defaults to true.',
      type: 'boolean',
      default: true,
    })
    .option('verbose', {
      description: 'Enable verbose logging for debugging, defaults to false.',
      type: 'boolean',
      default: false,
    })
    .option('publish', {
      description: 'Control whether the packages should be published, defaults to true.',
      type: 'boolean',
      default: true,
    })
    .option('changelog', {
      description:
        'Control whether a GitHub release and changelog should be generated, defaults to true.',
      type: 'boolean',
      default: true,
    })
    .options('onlyPublish', {
      description: 'Publish packages without performing other release steps.',
      type: 'boolean',
      default: false,
    })
    .option('tag', {
      description: 'Specify a custom tag for the release.',
      type: 'string',
    })
    .option('opt', {
      description: 'npm one time password',
      type: 'string',
    })
    .option('gitCommit', {
      description: 'Control whether to commit or not. (default to true)',
      type: 'boolean',
      default: true,
    })
    .option('gitTag', {
      description: 'Control whether to add git tag or not. (default to true)',
      type: 'boolean',
      default: true,
    })
    .parseAsync();

  /**
   * Nx keeps a dependency range untouched when the new version still satisfies it
   * (`preserveMatchingDependencyRanges`, on by default), so stable releases leave internal
   * peerDependencies such as `^5.0.0` alone.
   *
   * Prerelease versions (`5.65.0-rc.0` from `--version preminor --preid rc`, or experimental
   * `0.0.0-experimental.<sha>`) can never satisfy those ranges: semver only matches a prerelease
   * against a range with the same major.minor.patch. With the option on, Nx refuses to version;
   * there is no setting that leaves peers untouched. With it off, Nx pins every internal
   * dependency, peers included, to the exact prerelease version, which is also what an install of
   * a prerelease needs (`^5.0.0` would not accept `5.65.0-rc.0`).
   *
   * `--preid` alone does not make a prerelease: `--version patch --preid beta` is a stable bump.
   */
  const isPrerelease =
    options.version !== undefined &&
    (options.version.startsWith('pre') || /^v?\d+\.\d+\.\d+-/.test(options.version));
  const { releaseChangelog, releasePublish, releaseVersion } = new ReleaseClient(
    isPrerelease ? { version: { preserveMatchingDependencyRanges: false } } : {}
  );

  let workspaceVersion, projectsVersionData;

  if (!options.onlyPublish) {
    // A beta/rc version commit keeps its exact peer pins in git. Without this, the next stable
    // release would rewrite them to the exact stable version instead of keeping `^5.0.0`.
    const restoreManifests = isPrerelease ? () => {} : resetInternalPeerPins(options.dryRun);
    let versionResult;
    try {
      versionResult = await releaseVersion({
        specifier: options.version,
        dryRun: options.dryRun,
        verbose: options.verbose,
        gitCommit: options.gitCommit,
        preid: options.preid,
        gitCommitArgs: '--no-verify',
      });
    } finally {
      restoreManifests();
    }
    workspaceVersion = versionResult.workspaceVersion;
    projectsVersionData = versionResult.projectsVersionData;
  }

  // Run clean and build
  execSync('./node_modules/.bin/nx run-many --target=clean --nx-ignore-cycles', {
    stdio: 'inherit',
  });
  execSync('./node_modules/.bin/nx run-many --target=build --nx-ignore-cycles --skip-nx-cache', {
    stdio: 'inherit',
  });

  let publishResults;
  if (options.publish) {
    publishResults = await releasePublish({
      dryRun: options.dryRun,
      verbose: options.verbose,
      tag: options.tag,
      otp: options.otp,
    });
  }

  if (options.changelog && !options.onlyPublish) {
    await releaseChangelog({
      versionData: projectsVersionData,
      version: workspaceVersion,
      dryRun: options.dryRun,
      verbose: options.verbose,
      gitCommit: false,
      gitTag: options.gitTag,
    });
  }

  // Exit with code 0 if all publish results are successful, else 1
  if (publishResults) {
    const exitCode = Object.values(publishResults).every((result) => result.code === 0) ? 0 : 1;
    process.exit(exitCode);
  } else {
    process.exit();
  }
})();

/**
 * Sets every internal peerDependency pinned to an exact version (left by a prerelease) back to
 * `^<major>.0.0`, before Nx versions a stable release. In a dry run, the returned function puts
 * the original manifests back once Nx has read them.
 */
function resetInternalPeerPins(dryRun) {
  const manifests = listWorkspaceManifests().map((path) => ({
    path,
    raw: fs.readFileSync(path, 'utf8'),
  }));
  const internalNames = new Set(manifests.map(({ raw }) => JSON.parse(raw).name));
  const changed = manifests.filter(({ path, raw }) =>
    resetPeerPins(path, raw, internalNames, dryRun)
  );

  return () => {
    if (dryRun) {
      changed.forEach(({ path, raw }) => fs.writeFileSync(path, raw));
    }
  };
}

// The `packages/*` and `packages/*/*` workspaces from the root package.json.
function listWorkspaceManifests() {
  const subdirs = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${dir}/${entry.name}`);
  const groups = subdirs('packages');
  return ['packages', ...groups, ...groups.flatMap(subdirs)]
    .map((dir) => `${dir}/package.json`)
    .filter((path) => fs.existsSync(path));
}

/** Rewrites one manifest's exact internal peer pins; returns whether it changed anything. */
function resetPeerPins(path, raw, internalNames, dryRun) {
  const json = JSON.parse(raw);
  const peers = json.peerDependencies ?? {};
  let reset = false;
  for (const [name, range] of Object.entries(peers)) {
    const exact = /^(\d+)\.\d+\.\d+(-.+)?$/.exec(range);
    if (internalNames.has(name) && exact !== null) {
      peers[name] = `^${exact[1]}.0.0`;
      reset = true;
      // Nx's dry-run diff reads the reset file, so this is the only place the change shows.
      console.log(`${dryRun ? '[dry-run] ' : ''}${path}: peer ${name} ${range} -> ${peers[name]}`);
    }
  }
  if (reset) {
    fs.writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
  }
  return reset;
}
