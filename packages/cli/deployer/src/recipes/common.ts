import path from 'node:path';

import {
  after,
  askConfirmation,
  cd,
  commandSupportsOption,
  desc,
  fail,
  get,
  info,
  invoke,
  parse,
  run,
  runLocally,
  set,
  task,
  test,
  timestamp,
  warning,
  writeln,
} from '../api';
import { getDeployer } from '../deployer';
import { GracefulShutdownError } from '../errors';
import { escapeShellArg } from '../utils/shell';

export interface ReleaseLogEntry {
  created_at: string;
  release_name: string;
  user: string;
  target: string;
}

const trimSlashes = (value: string) => value.replace(/^\/+|\/+$/g, '');

const LOCK_FILE = '{{deploy_path}}/.dep/deploy.lock';
const PUBLISHED_FILE = '{{deploy_path}}/.dep/published_releases';

/**
 * `keep_releases` as a number. Anything else would make the cleanup delete every release.
 */
export const parseKeepReleases = (value: unknown): number => {
  const keep = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof keep !== 'number' || !Number.isInteger(keep) || keep === 0 || keep < -1) {
    throw new Error(
      `The "keep_releases" option must be a whole number of 1 or more, or -1 to keep every release, not "${String(value)}".`
    );
  }
  return keep;
};

/**
 * Port of Deployer's `recipe/common.php` and `recipe/deploy/*`: the zero-downtime release flow.
 *
 * Layout on each host:
 *
 *   {{deploy_path}}/
 *     .dep/          deploy state: lock, release log, git mirror
 *     releases/1 2 3 one directory per release
 *     shared/        files and directories kept across releases
 *     current ->     symlink to the live release
 */
export const registerCommonRecipe = () => {
  // -------------------------------------------------------------------------
  // Config
  // -------------------------------------------------------------------------

  set('keep_releases', 10);
  set('repository', '');
  set('default_timeout', 300);
  set('env', {});
  set('shared_dirs', []);
  set('shared_files', []);
  set('copy_dirs', []);
  set('clear_paths', []);
  set('clear_use_sudo', false);
  set('cleanup_use_sudo', false);
  set('writable_dirs', []);
  set('writable_mode', 'group');
  set('writable_recursive', true);
  set('writable_use_sudo', false);
  set('writable_chmod_mode', '0755');
  set('update_code_strategy', 'archive');
  set('git_ssh_command', 'ssh -o StrictHostKeyChecking=accept-new');
  set('sub_directory', false);
  set('bin/git', 'git');
  set('branch', '');
  set('log_files', '');
  set('current_path', '{{deploy_path}}/current');

  set('user', async () => {
    if (process.env.CI) {
      return 'ci';
    }
    try {
      const name = await runLocally('git config --get user.name');
      if (name) {
        return name;
      }
    } catch {
      // Fall back to the system user.
    }
    return runLocally('whoami');
  });

  set('target', async () => {
    const { input } = getDeployer();
    if (input.tag) {
      return input.tag;
    }
    if (input.revision) {
      return input.revision;
    }
    const branch = await get<string>('branch', '');
    return branch || 'HEAD';
  });

  set('use_relative_symlink', () => commandSupportsOption('ln', '--relative'));
  set('use_atomic_symlink', () => commandSupportsOption('mv', '--no-target-directory'));
  set('bin/symlink', async () =>
    (await get<boolean>('use_relative_symlink')) ? 'ln -nfs --relative' : 'ln -nfs'
  );

  set('http_user', async () => {
    const found = await run(
      "ps axo comm,user | grep -E '[a]pache|[h]ttpd|[_]www|[w]ww-data|[n]ginx|[c]addy' | grep -v root | sort | awk '{print $NF}' | uniq",
      { nothrow: true }
    );
    const user = found.split('\n')[0]?.trim();
    if (!user) {
      throw new Error(
        "Can not detect the web server user. Set it with: set('http_user', 'www-data')."
      );
    }
    return user;
  });

  set('http_group', async () => run('id -gn {{http_user}}'));

  set('releases_log', async (): Promise<ReleaseLogEntry[]> => {
    if (!(await test('[ -f {{deploy_path}}/.dep/releases_log ]'))) {
      return [];
    }
    const lines = (await run('tail -n 300 {{deploy_path}}/.dep/releases_log')).split('\n');
    const entries: ReleaseLogEntry[] = [];
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line) as ReleaseLogEntry);
      } catch {
        // Skip a broken line, as Deployer does.
      }
    }
    return entries;
  });

  // Release names, newest first, that still have a directory in releases/.
  set('releases_list', async (): Promise<string[]> => {
    const releasesDir = '{{deploy_path}}/releases';
    if (!(await test(`[ -d ${releasesDir} ] && [ "$(ls -A ${releasesDir})" ]`))) {
      return [];
    }
    const dirs = new Set(
      (await run(`cd ${releasesDir} && ls -1 -d */`))
        .split('\n')
        .map((dir) => dir.trim().replace(/\/$/, ''))
        .filter(Boolean)
    );
    const log = await get<ReleaseLogEntry[]>('releases_log');
    const names: string[] = [];
    for (const entry of [...log].reverse()) {
      const name = String(entry.release_name);
      if (dirs.has(name) && !names.includes(name)) {
        names.push(name);
      }
    }
    return names;
  });

  set('release_name', async () => {
    const latest = await run('cat {{deploy_path}}/.dep/latest_release 2>/dev/null || echo 0');
    return String((Number.parseInt(latest, 10) || 0) + 1);
  });

  set('release_path', async () => {
    if (!(await test('[ -h {{deploy_path}}/release ]'))) {
      throw new Error(await parse('The "release_path" ({{deploy_path}}/release) does not exist.'));
    }
    const link = await run('readlink {{deploy_path}}/release');
    return link.startsWith('/') ? link : `${await get<string>('deploy_path')}/${link}`;
  });

  set('release_or_current_path', async () =>
    (await test('[ -h {{deploy_path}}/release ]')) ? get('release_path') : get('current_path')
  );

  set('previous_release', async () => {
    const releases = await get<string[]>('releases_list');
    if (!releases[1]) {
      throw new Error('There is no previous release.');
    }
    return `{{deploy_path}}/releases/${releases[1]}`;
  });

  // Releases that went live. A release that failed before deploy:symlink is not in the list.
  // A host deployed before this file existed has no list: every release counts as published,
  // and BAD_RELEASE alone keeps a failed release out of a rollback.
  set('published_releases', async (): Promise<string[]> => {
    if (!(await test(`[ -f ${PUBLISHED_FILE} ]`))) {
      return get<string[]>('releases_list');
    }
    return (await run(`cat ${PUBLISHED_FILE}`))
      .split('\n')
      .map((name) => name.trim())
      .filter(Boolean);
  });

  set('rollback_candidate', async () => {
    const current = path.posix.basename(await run('readlink {{current_path}}'));
    const releases = await get<string[]>('releases_list');
    const published = new Set(await get<string[]>('published_releases'));
    let found = false;
    for (const release of releases) {
      if (
        found &&
        published.has(release) &&
        !(await test(`[ -f {{deploy_path}}/releases/${release}/BAD_RELEASE ]`))
      ) {
        return release;
      }
      if (release === current) {
        found = true;
      }
    }
    throw new Error("Can't find a rollback candidate.");
  });

  // -------------------------------------------------------------------------
  // Tasks
  // -------------------------------------------------------------------------

  desc('Shows what is being deployed');
  task('deploy:info', async () => {
    await info(`deploying ${await get<string>('target')}`);
  });

  desc('Prepares the host for deploy');
  task('deploy:setup', async () => {
    await run('[ -d {{deploy_path}} ] || mkdir -p {{deploy_path}}');
    await cd('{{deploy_path}}');
    await run('[ -d .dep ] || mkdir .dep');
    await run('[ -d releases ] || mkdir releases');
    await run('[ -d shared ] || mkdir shared');

    if (await test('[ ! -L {{current_path}} ] && [ -d {{current_path}} ]')) {
      throw new Error(
        await parse(
          'There is a directory (not a symlink) at {{current_path}}.\nRemove it, then run the deploy again.'
        )
      );
    }
  });

  desc('Locks deploy');
  task('deploy:lock', async () => {
    const user = escapeShellArg(await get<string>('user'));
    // With noclobber (set -C), creating the file fails if it exists, so two deploys can't both
    // take the lock.
    const result = await run(
      `if ( set -C; echo ${user} > ${LOCK_FILE} ) 2>/dev/null; then echo +acquired; elif [ -f ${LOCK_FILE} ]; then echo +locked; else echo +error; fi`
    );
    if (result === '+error') {
      throw new Error(
        await parse(
          `Could not create the lock file ${LOCK_FILE}.\nCheck that the folder exists and that the deploy user can write to it.`
        )
      );
    }
    if (result !== '+acquired') {
      const lockedBy = await run(`cat ${LOCK_FILE} 2>/dev/null || true`);
      throw new GracefulShutdownError(
        `Deploy locked by ${lockedBy || 'another deploy'}.\nRun "strapi dep deploy:unlock" to unlock.`
      );
    }
    set('deploy_lock_held', true);
  });

  desc('Unlocks deploy');
  task('deploy:unlock', async () => {
    await run(`rm -f ${LOCK_FILE}`);
    set('deploy_lock_held', false);
  });

  // A failed deploy removes the lock only if it took it. Otherwise it would remove the lock of
  // another deploy that is still running.
  task('deploy:unlock_if_held', async () => {
    if (await get<boolean>('deploy_lock_held', false)) {
      await invoke('deploy:unlock');
    }
  }).hidden();

  // A release that failed is marked bad, so a later rollback never picks it.
  task('deploy:mark_failed_release', async () => {
    const created = await get<string>('deploy_created_release', '');
    if (!created || !(await test(`[ -d {{deploy_path}}/releases/${created} ]`))) {
      return;
    }
    const current = (await test('[ -h {{current_path}} ]'))
      ? path.posix.basename(await run('readlink {{current_path}}'))
      : '';
    // A release that is live stays unmarked: the rollback compares against it.
    if (created !== current) {
      await run(
        `echo ${escapeShellArg(`${timestamp()},${await get<string>('user')},failed`)} > {{deploy_path}}/releases/${created}/BAD_RELEASE`
      );
    }
  }).hidden();

  desc('Checks if deploy is locked');
  task('deploy:is_locked', async () => {
    if (await test(`[ -f ${LOCK_FILE} ]`)) {
      const lockedBy = await run(`cat ${LOCK_FILE}`);
      throw new GracefulShutdownError(`Deploy is locked by ${lockedBy}.`);
    }
    await info('deploy is unlocked');
  });

  desc('Prepares the release directory');
  task('deploy:release', async () => {
    await cd('{{deploy_path}}');

    // A failed deploy can leave the release symlink behind.
    if (await test('[ -h release ]')) {
      await run('rm release');
    }

    const releaseName = await get<string>('release_name');
    if (await test(`[ -d releases/${releaseName} ]`)) {
      throw new Error(`Release name "${releaseName}" already exists.`);
    }

    await run(`echo ${escapeShellArg(releaseName)} > .dep/latest_release`);

    const entry: ReleaseLogEntry = {
      created_at: timestamp(),
      release_name: releaseName,
      user: await get<string>('user'),
      target: await get<string>('target'),
    };
    await run(`echo ${escapeShellArg(JSON.stringify(entry))} >> .dep/releases_log`);

    const releasePath = `{{deploy_path}}/releases/${releaseName}`;
    await run(`mkdir -p ${releasePath}`);
    set('deploy_created_release', releaseName);
    await run(`{{bin/symlink}} ${releasePath} {{deploy_path}}/release`);

    const releases = await get<string[]>('releases_list');
    set('releases_list', [releaseName, ...releases.filter((name) => name !== releaseName)]);
  });

  desc('Updates code');
  task('deploy:update_code', async () => {
    const git = await get<string>('bin/git');
    const repository = await get<string>('repository');
    const target = await get<string>('target');
    const subDirectory = await get<string | false>('sub_directory', false);

    if (!repository) {
      throw new Error('Set the "repository" config option to the git URL of your project.');
    }

    const targetWithDir = subDirectory ? `${target}:${subDirectory}` : target;
    const bare = await parse('{{deploy_path}}/.dep/repo');
    const env = {
      GIT_TERMINAL_PROMPT: '0',
      GIT_SSH_COMMAND: await get<string>('git_ssh_command'),
    };

    const clone = async () => {
      await run(`[ -d ${bare} ] || mkdir -p ${bare}`);
      await run(
        `[ -f ${bare}/HEAD ] || ${git} clone --mirror ${escapeShellArg(repository)} ${bare} 2>&1`,
        {
          env,
        }
      );
    };

    await clone();
    await cd(bare);

    // When the repository URL changed, start a new mirror.
    const origin = await run(`${git} config --get remote.origin.url`, { nothrow: true });
    if (origin.trim() !== repository) {
      await cd('{{deploy_path}}');
      await run(`rm -rf ${bare}`);
      await clone();
      await cd(bare);
    }

    await run(`${git} remote update 2>&1`, { env });

    const strategy = await get<string>('update_code_strategy');
    if (strategy === 'archive') {
      await run(
        `${git} archive ${escapeShellArg(targetWithDir)} | tar -x -f - -C {{release_path}} 2>&1`
      );
    } else if (strategy === 'clone') {
      await cd('{{release_path}}');
      await run(`${git} clone -l ${bare} .`);
      await run(`${git} remote set-url origin ${escapeShellArg(repository)}`, { env });
      await run(`${git} checkout --force ${escapeShellArg(target)}`);
    } else {
      throw new Error(`Unknown update_code_strategy "${strategy}": use "archive" or "clone".`);
    }

    await cd(bare);
    const revision = await run(`${git} rev-list ${escapeShellArg(target)} -1`);
    await run(`echo ${escapeShellArg(revision)} > {{release_path}}/REVISION`);
  });

  desc('Creates symlinks for shared files and dirs');
  task('deploy:shared', async () => {
    const sharedPath = '{{deploy_path}}/shared';
    const sharedDirs = (await get<string[]>('shared_dirs')).map(trimSlashes);
    const sharedFiles = await get<string[]>('shared_files');

    for (const a of sharedDirs) {
      for (const b of sharedDirs) {
        if (a !== b && `${b}/`.startsWith(`${a}/`)) {
          throw new Error(`Can not share the same directory twice: "${a}" contains "${b}".`);
        }
      }
    }

    for (const dir of sharedDirs) {
      const parent = path.posix.dirname(dir);

      if (!(await test(`[ -d ${sharedPath}/${dir} ]`))) {
        await run(`mkdir -p ${sharedPath}/${dir}`);
        // Keep the content that the release has for a new shared dir.
        if (await test(`[ -d $(echo {{release_path}}/${dir}) ]`)) {
          await run(`cp -r {{release_path}}/${dir} ${sharedPath}/${parent}`);
        }
      }

      await run(`rm -rf {{release_path}}/${dir}`);
      await run(`mkdir -p $(dirname {{release_path}}/${dir})`);
      await run(`{{bin/symlink}} ${sharedPath}/${dir} {{release_path}}/${dir}`);
    }

    for (const file of sharedFiles) {
      const dirname = path.posix.dirname(file);

      if (!(await test(`[ -d ${sharedPath}/${dirname} ]`))) {
        await run(`mkdir -p ${sharedPath}/${dirname}`);
      }

      if (
        !(await test(`[ -f ${sharedPath}/${file} ]`)) &&
        (await test(`[ -f {{release_path}}/${file} ]`))
      ) {
        await run(`cp -r {{release_path}}/${file} ${sharedPath}/${file}`);
      }

      await run(
        `if [ -f $(echo {{release_path}}/${file}) ]; then rm -rf {{release_path}}/${file}; fi`
      );
      await run(
        `if [ ! -d $(echo {{release_path}}/${dirname}) ]; then mkdir -p {{release_path}}/${dirname}; fi`
      );
      await run(`[ -f ${sharedPath}/${file} ] || touch ${sharedPath}/${file}`);
      await run(`{{bin/symlink}} ${sharedPath}/${file} {{release_path}}/${file}`);
    }
  });

  desc('Makes writable dirs');
  task('deploy:writable', async () => {
    const dirs = (await get<string[]>('writable_dirs')).join(' ');
    const mode = await get<string>('writable_mode');
    const recursive = (await get<boolean>('writable_recursive')) ? '-R' : '';
    const sudo = (await get<boolean>('writable_use_sudo')) ? 'sudo' : '';

    if (!dirs.trim() || mode === 'skip') {
      return;
    }

    await cd('{{release_or_current_path}}');
    await run(`mkdir -p ${dirs}`);

    switch (mode) {
      case 'user':
        await run(`${sudo} chmod ${recursive} u+rwX ${dirs}`);
        break;
      case 'group':
        await run(`${sudo} chgrp -H ${recursive} {{http_group}} ${dirs}`);
        await run(`${sudo} chmod ${recursive} g+rwX ${dirs}`);
        break;
      case 'chown':
        await run(`${sudo} chown -L ${recursive} {{http_user}} ${dirs}`);
        break;
      case 'chgrp':
        await run(`${sudo} chgrp -H ${recursive} {{http_group}} ${dirs}`);
        break;
      case 'chmod':
        await run(`${sudo} chmod ${recursive} {{writable_chmod_mode}} ${dirs}`);
        break;
      case 'sticky':
        await run(`${sudo} chgrp -H ${recursive} {{http_group}} ${dirs}`);
        await run(`${sudo} chmod ${recursive} g+rwxs ${dirs}`);
        break;
      case 'acl': {
        if (!(await test('hash setfacl 2>/dev/null'))) {
          throw new Error(
            'setfacl is missing on the host. Install the "acl" package, or change writable_mode.'
          );
        }
        for (const dir of dirs.split(' ')) {
          if (!(await test(`getfacl -p ${dir} | grep "^user:{{http_user}}:.*w" -q`))) {
            await run(
              `${sudo} setfacl -L ${recursive} -m u:"{{http_user}}":rwX -m u:$(whoami):rwX ${dir}`
            );
            await run(
              `${sudo} setfacl -dL ${recursive} -m u:"{{http_user}}":rwX -m u:$(whoami):rwX ${dir}`
            );
          }
        }
        break;
      }
      default:
        throw new Error(
          `Unknown writable_mode "${mode}": use user, group, chown, chgrp, chmod, sticky, acl or skip.`
        );
    }
  });

  desc('Copies directories from the previous release');
  task('deploy:copy_dirs', async () => {
    const releases = await get<string[]>('releases_list');
    if (releases.length < 2) {
      return;
    }
    for (const dir of await get<string[]>('copy_dirs')) {
      const source = `{{previous_release}}/${trimSlashes(dir)}`;
      if (await test(`[ -d ${source} ]`)) {
        await run(`mkdir -p {{release_path}}/${trimSlashes(dir)}`);
        await run(`rsync -a ${source}/ {{release_path}}/${trimSlashes(dir)}`);
      }
    }
  });

  desc('Cleans up files and directories');
  task('deploy:clear_paths', async () => {
    const paths = await get<string[]>('clear_paths');
    const sudo = (await get<boolean>('clear_use_sudo')) ? 'sudo' : '';
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100).map((item) => `{{release_path}}/${item}`);
      await run(`${sudo} rm -rf ${batch.join(' ')}`);
    }
  });

  desc('Creates symlink to the release');
  task('deploy:symlink', async () => {
    const releaseName = path.posix.basename(await run('readlink {{deploy_path}}/release'));

    if (await get<boolean>('use_atomic_symlink')) {
      await run('mv -T {{deploy_path}}/release {{current_path}}');
    } else {
      // Replace the symlink, then remove the release link.
      await run('cd {{deploy_path}} && {{bin/symlink}} {{release_path}} {{current_path}}');
      await run('cd {{deploy_path}} && rm release');
    }

    // Only a release that went live can be a rollback target.
    await run(`echo ${escapeShellArg(releaseName)} >> ${PUBLISHED_FILE}`);
  });

  desc('Cleans up old releases');
  task('deploy:cleanup', async () => {
    const releases = await get<string[]>('releases_list');
    const keep = parseKeepReleases(await get<unknown>('keep_releases'));
    const sudo = (await get<boolean>('cleanup_use_sudo')) ? 'sudo' : '';
    const current = (await test('[ -h {{current_path}} ]'))
      ? path.posix.basename(await run('readlink {{current_path}}'))
      : '';

    await cd('{{deploy_path}}');
    // A failed deploy can leave a broken release symlink.
    await run(`if [ -h release ]; then ${sudo} rm release; fi`);

    if (keep === -1) {
      return;
    }

    for (const release of releases.slice(keep)) {
      // After a rollback, the live release can be older than the releases to keep.
      if (release === current) {
        continue;
      }
      await run(`${sudo} rm -rf {{deploy_path}}/releases/${release}`);
    }
  });

  desc('Shows the success message');
  task('deploy:success', async () => {
    await info('successfully deployed!');
  });

  desc('Hook that runs when deploy fails');
  task('deploy:failed', async () => {}).hidden();

  desc('Checks if the remote target is already deployed');
  task('deploy:check_remote', async () => {
    const repository = await get<string>('repository');
    if (!repository) {
      throw new Error('Set the "repository" config option to the git URL of your project.');
    }
    const target = await get<string>('target');
    const remote = await runLocally(
      `git ls-remote ${escapeShellArg(repository)} ${escapeShellArg(target)}`
    );
    const revision = remote.split(/\s+/)[0] || (/^[0-9a-f]{7,40}$/.test(target) ? target : '');
    if (!revision) {
      throw new Error(`Can not find the revision of "${target}" in ${repository}.`);
    }
    if (await test('[ -f {{current_path}}/REVISION ]')) {
      const current = await run('cat {{current_path}}/REVISION');
      if (current.trim() === revision) {
        throw new GracefulShutdownError('Already up-to-date.');
      }
    }
    await info(`deploying revision ${revision}`);
  });

  desc('Prepares a new release');
  task('deploy:prepare', [
    'deploy:info',
    'deploy:setup',
    'deploy:lock',
    'deploy:release',
    'deploy:update_code',
    'deploy:shared',
    'deploy:writable',
  ]);

  desc('Publishes the release');
  task('deploy:publish', ['deploy:symlink', 'deploy:unlock', 'deploy:cleanup', 'deploy:success']);

  desc('Deploys your project');
  task('deploy', ['deploy:prepare', 'deploy:publish']);

  fail('deploy', 'deploy:failed');
  // A deploy that stops on another deploy's lock removes the locks it took on the other hosts.
  getDeployer().cleanupOnStop.add('deploy:unlock_if_held');
  after('deploy:failed', 'deploy:mark_failed_release');
  after('deploy:failed', 'deploy:unlock_if_held');

  desc('Rolls back to the previous release');
  task('rollback', async () => {
    await cd('{{deploy_path}}');
    const current = path.posix.basename(await run('readlink {{current_path}}'));
    const candidate = await get<string>('rollback_candidate');

    await writeln(`Current release is ${current}.`);

    if (!(await test(`[ -d releases/${candidate} ]`))) {
      throw new Error(
        await parse(`Release "${candidate}" not found in "{{deploy_path}}/releases".`)
      );
    }

    if (await test(`[ -f releases/${candidate}/BAD_RELEASE ]`)) {
      await warning(`Candidate ${candidate} is marked as a bad release.`);
      if (!(await askConfirmation(`Continue rollback to ${candidate}?`))) {
        await writeln('Rollback aborted.');
        return;
      }
    }

    await writeln(`Rolling back to release ${candidate}.`);
    await run(`{{bin/symlink}} releases/${candidate} {{current_path}}`);

    // Mark the release as bad, so the next rollback skips it.
    await run(
      `echo ${escapeShellArg(`${timestamp()},${await get<string>('user')}`)} > releases/${current}/BAD_RELEASE`
    );

    await info(`rollback to release ${candidate} was successful`);
  });

  desc('Shows the list of releases');
  task('releases', async () => {
    await cd('{{deploy_path}}');
    const log = await get<ReleaseLogEntry[]>('releases_log');
    const releases = await get<string[]>('releases_list');
    const published = new Set(await get<string[]>('published_releases'));
    const current = (await test('[ -h {{current_path}} ]'))
      ? path.posix.basename(await run('readlink {{current_path}}'))
      : '';

    const { renderTable } = await import('../executor/planner');
    const rows: string[][] = [];

    for (const entry of log) {
      const name = String(entry.release_name);
      if (!releases.includes(name)) {
        continue;
      }
      const notes: string[] = [];
      if (name === current) notes.push('current');
      if (await test(`[ -f releases/${name}/BAD_RELEASE ]`)) notes.push('bad');
      else if (name !== current && !published.has(name)) notes.push('not published');
      const revision = (await test(`[ -f releases/${name}/REVISION ]`))
        ? (await run(`cat releases/${name}/REVISION`)).slice(0, 7)
        : '';
      rows.push([
        entry.created_at,
        notes.length > 0 ? `${name} (${notes.join(', ')})` : name,
        entry.user,
        entry.target,
        revision,
      ]);
    }

    await writeln(renderTable(['Date (UTC)', 'Release', 'Author', 'Target', 'Commit'], rows));
  });

  desc('Shows application logs');
  task('logs:app', async () => {
    const files = await get<string>('log_files');
    if (!files) {
      throw new Error('Set the "log_files" config option to the log files to show.');
    }
    await cd('{{current_path}}');
    await run('tail -F {{log_files}}', { realTimeOutput: true, timeout: null });
  });
};
