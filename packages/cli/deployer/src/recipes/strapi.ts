import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import {
  after,
  cd,
  desc,
  get,
  info,
  invoke,
  run,
  runLocally,
  set,
  task,
  test,
  testLocally,
  upload,
} from '../api';
import { escapeShellArg } from '../utils/shell';
import { registerCommonRecipe } from './common';
import { registerProvisionRecipe } from './provision';
import { runRecipeOnce } from './use';

export type PackageManager = 'npm' | 'yarn' | 'pnpm';

/**
 * Picks the package manager from the lockfile in `dir`.
 */
export const detectPackageManager = async (
  exists: (condition: string) => Promise<boolean>,
  dir: string
): Promise<PackageManager> => {
  if (await exists(`[ -f ${dir}/pnpm-lock.yaml ]`)) {
    return 'pnpm';
  }
  if (await exists(`[ -f ${dir}/yarn.lock ]`)) {
    return 'yarn';
  }
  return 'npm';
};

/**
 * The install command that respects the lockfile. It installs devDependencies too:
 * `strapi build` needs them.
 */
export const installCommand = async (
  exists: (condition: string) => Promise<boolean>,
  dir: string,
  packageManager: PackageManager
): Promise<string> => {
  switch (packageManager) {
    case 'pnpm':
      return '{{bin/pnpm}} install --frozen-lockfile';
    case 'yarn':
      return (await exists(`[ -f ${dir}/.yarnrc.yml ]`))
        ? '{{bin/yarn}} install --immutable'
        : '{{bin/yarn}} install --frozen-lockfile';
    default:
      return (await exists(`[ -f ${dir}/package-lock.json ]`))
        ? '{{bin/npm}} ci --include=dev'
        : '{{bin/npm}} install --include=dev';
  }
};

const binFor = (packageManager: PackageManager) => `{{bin/${packageManager}}}`;

/**
 * Strapi recipe: the common release flow, plus dependency install, admin build and restart.
 *
 * - `build_strategy: server` (default) builds on each host after the code update.
 * - `build_strategy: local` clones and builds once on this machine, then uploads the release
 *   with rsync. Each host still installs its own node_modules, because native modules
 *   such as sharp are built for the host's system.
 */
export const registerStrapiRecipe = () => {
  runRecipeOnce('recipe/common', registerCommonRecipe);
  runRecipeOnce('recipe/provision', registerProvisionRecipe);

  // -------------------------------------------------------------------------
  // Config
  // -------------------------------------------------------------------------

  // `.tmp` holds the SQLite database by default, so it must survive each release.
  set('shared_dirs', ['public/uploads', '.tmp']);
  set('shared_files', ['.env']);
  set('writable_dirs', ['public/uploads', '.tmp']);
  set('writable_mode', 'user');

  set('bin/node', 'node');
  set('bin/npm', 'npm');
  set('bin/yarn', 'yarn');
  set('bin/pnpm', 'pnpm');

  set('node_env', 'production');
  set('build_strategy', 'server');
  set('install_timeout', 1800);
  set('build_timeout', 1800);
  set('restart_command', '');
  set('check_env', true);

  set('package_manager', () => detectPackageManager(test, '{{release_or_current_path}}'));
  set('install_command', async () =>
    installCommand(
      test,
      '{{release_or_current_path}}',
      await get<PackageManager>('package_manager')
    )
  );
  set(
    'build_command',
    async () => `${binFor(await get<PackageManager>('package_manager'))} run build`
  );

  set('local_build_path', () => {
    const id = createHash('sha1').update(process.cwd()).digest('hex').slice(0, 12);
    return path.join(os.tmpdir(), 'strapi-deployer', id);
  });
  set('upload_exclude', ['.git', '/node_modules', '/.env', '/public/uploads', '/.tmp']);

  // -------------------------------------------------------------------------
  // Tasks
  // -------------------------------------------------------------------------

  desc('Builds the release on this machine, when build_strategy is "local"');
  task('strapi:build_local', async () => {
    if ((await get<string>('build_strategy')) !== 'local') {
      return;
    }

    const repository = await get<string>('repository');
    if (!repository) {
      throw new Error('Set the "repository" config option to the git URL of your project.');
    }

    const dir = await get<string>('local_build_path');
    const target = await get<string>('target');
    const env = { GIT_TERMINAL_PROMPT: '0' };
    const quotedDir = escapeShellArg(dir);

    await info(`building ${target} in ${dir}`);
    await runLocally(`rm -rf ${quotedDir} && mkdir -p ${escapeShellArg(path.dirname(dir))}`);
    await runLocally(`{{bin/git}} clone ${escapeShellArg(repository)} ${quotedDir} 2>&1`, {
      env,
      timeout: null,
    });
    await runLocally(`{{bin/git}} checkout --force ${escapeShellArg(target)} 2>&1`, { cwd: dir });
    await runLocally('{{bin/git}} rev-parse HEAD > REVISION', { cwd: dir });

    const localExists = testLocally;
    const packageManager = await detectPackageManager(localExists, quotedDir);
    await runLocally(await installCommand(localExists, quotedDir, packageManager), {
      cwd: dir,
      timeout: await get<number>('install_timeout'),
    });
    await runLocally(`${binFor(packageManager)} run build`, {
      cwd: dir,
      env: { NODE_ENV: await get<string>('node_env') },
      timeout: await get<number>('build_timeout'),
    });
  }).once();

  desc('Updates code from git, or uploads the local build');
  task('strapi:update_code', async () => {
    if ((await get<string>('build_strategy')) !== 'local') {
      await invoke('deploy:update_code');
      return;
    }

    const dir = await get<string>('local_build_path');
    const excludes = (await get<string[]>('upload_exclude')).map((item) => `--exclude=${item}`);
    await upload(`${dir}/`, '{{release_path}}/', { options: excludes, timeout: null });
  });

  desc('Checks that the shared .env file has content');
  task('strapi:check_env', async () => {
    const sharedFiles = await get<string[]>('shared_files');
    if (!(await get<boolean>('check_env')) || !sharedFiles.includes('.env')) {
      return;
    }
    if (!(await test('[ -s {{deploy_path}}/shared/.env ]'))) {
      throw new Error(
        `The file ${await get<string>('deploy_path')}/shared/.env is empty.\n` +
          'Put your production configuration in it (APP_KEYS, API_TOKEN_SALT, ADMIN_JWT_SECRET, ' +
          'TRANSFER_TOKEN_SALT, JWT_SECRET, ENCRYPTION_KEY, database settings), then deploy again.'
      );
    }
  });

  desc('Installs dependencies');
  task('deps:install', async () => {
    await cd('{{release_or_current_path}}');
    await run('{{install_command}}', { timeout: await get<number>('install_timeout') });
  });

  desc('Builds the Strapi admin panel');
  task('strapi:build', async () => {
    if ((await get<string>('build_strategy')) === 'local') {
      await info('admin panel already built locally');
      return;
    }
    await cd('{{release_or_current_path}}');
    await run('{{build_command}}', {
      env: { NODE_ENV: await get<string>('node_env') },
      timeout: await get<number>('build_timeout'),
    });
  });

  desc('Restarts Strapi with the "restart_command" config option');
  task('strapi:restart', async () => {
    const command = await get<string>('restart_command');
    if (!command) {
      throw new Error(
        'Set the "restart_command" config option, for example: pm2 reload strapi, or sudo systemctl restart strapi.'
      );
    }
    await cd('{{current_path}}');
    await run(command);
  });

  desc('Prepares a new release');
  task('deploy:prepare', [
    'deploy:info',
    'deploy:setup',
    'deploy:lock',
    'deploy:release',
    'strapi:update_code',
    'deploy:shared',
    'strapi:check_env',
    'deploy:writable',
  ]);

  desc('Deploys your Strapi project');
  task('deploy', [
    'strapi:build_local',
    'deploy:prepare',
    'deps:install',
    'strapi:build',
    'deploy:publish',
  ]);

  after('deploy:symlink', 'strapi:restart');
  after('rollback', 'strapi:restart');
};
