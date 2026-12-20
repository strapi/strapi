import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { localhost, set, task, before, run, cd, invoke } from '../api';
import { RunError } from '../errors';
import { parseKeepReleases } from '../recipes/common';
import { getDeployer, resetDeployer } from '../deployer';
import { Master } from '../executor/master';
import { Output } from '../output';
import { loadCommonRecipe } from '../recipes';

/**
 * Runs the common recipe for real against localhost: a local git repository, a temporary
 * deploy path, and the same shell commands a server would get over SSH.
 */

let root: string;
let repo: string;
let deployPath: string;
let printed: string[];

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: repo,
    stdio: 'pipe',
  });

const commit = (file: string, content: string) => {
  fs.writeFileSync(path.join(repo, file), content);
  git('add', '.');
  git('commit', '-m', `update ${file}`);
};

const setupDeployer = () => {
  const deployer = resetDeployer();
  printed = [];
  deployer.output = new Output({
    ansi: false,
    write: (text) => printed.push(text),
    writeError: (text) => printed.push(text),
  });
  deployer.interactive = false;

  loadCommonRecipe();
  set('repository', repo);
  set('branch', 'main');
  set('keep_releases', 2);
  set('shared_files', ['.env']);
  set('shared_dirs', ['public/uploads']);
  set('writable_mode', 'skip');
  localhost('local').setDeployPath(deployPath);

  return deployer;
};

const deploy = async (command = 'deploy') => {
  const deployer = getDeployer();
  return new Master(deployer).run(command, [deployer.getHost('local')]);
};

const currentRelease = () => path.basename(fs.realpathSync(path.join(deployPath, 'current')));

describe('deploy to localhost with the common recipe', () => {
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-deployer-test-'));
    repo = path.join(root, 'repo');
    deployPath = path.join(root, 'deploy');
    fs.mkdirSync(repo);
    git('init', '-b', 'main');
    fs.mkdirSync(path.join(repo, 'public', 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'public', 'uploads', 'logo.txt'), 'logo');
    commit('index.js', 'v1');
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    setupDeployer();
  });

  it('creates the first release, the shared files and the current symlink', async () => {
    const result = await deploy();

    expect(result, printed.join('')).toEqual({ ok: true });
    expect(currentRelease()).toBe('1');
    expect(fs.readFileSync(path.join(deployPath, 'current', 'index.js'), 'utf8')).toBe('v1');
    expect(fs.readFileSync(path.join(deployPath, 'current', 'REVISION'), 'utf8').trim()).toMatch(
      /^[0-9a-f]{40}$/
    );

    // Shared files and dirs are symlinks into shared/, which keeps the release content.
    expect(fs.lstatSync(path.join(deployPath, 'current', '.env')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(deployPath, 'shared', '.env'))).toBe(true);
    expect(
      fs.readFileSync(path.join(deployPath, 'shared', 'public', 'uploads', 'logo.txt'), 'utf8')
    ).toBe('logo');

    expect(fs.existsSync(path.join(deployPath, '.dep', 'deploy.lock'))).toBe(false);
    expect(fs.existsSync(path.join(deployPath, 'release'))).toBe(false);
    expect(printed.join('')).toContain('task deploy:symlink');
  });

  it('switches current to a new release and keeps shared data', async () => {
    fs.writeFileSync(path.join(deployPath, 'shared', '.env'), 'SECRET=1');
    commit('index.js', 'v2');

    const result = await deploy();

    expect(result, printed.join('')).toEqual({ ok: true });
    expect(currentRelease()).toBe('2');
    expect(fs.readFileSync(path.join(deployPath, 'current', 'index.js'), 'utf8')).toBe('v2');
    expect(fs.readFileSync(path.join(deployPath, 'current', '.env'), 'utf8')).toBe('SECRET=1');
  });

  it('rolls back to the previous release and marks the bad one', async () => {
    const result = await deploy('rollback');

    expect(result, printed.join('')).toEqual({ ok: true });
    expect(currentRelease()).toBe('1');
    expect(fs.existsSync(path.join(deployPath, 'releases', '2', 'BAD_RELEASE'))).toBe(true);
  });

  it('keeps only keep_releases releases', async () => {
    commit('index.js', 'v3');

    const result = await deploy();

    expect(result, printed.join('')).toEqual({ ok: true });
    expect(currentRelease()).toBe('3');
    expect(fs.readdirSync(path.join(deployPath, 'releases')).sort()).toEqual(['2', '3']);
  });

  it('runs deploy:failed and unlocks when a task fails, and leaves current as it was', async () => {
    task('broken', async () => {
      await run('exit 3');
    });
    before('deploy:symlink', 'broken');

    const result = await deploy();

    expect(result.ok).toBe(false);
    expect(result.failedTask).toBe('broken');
    expect(currentRelease()).toBe('3');
    expect(fs.existsSync(path.join(deployPath, '.dep', 'deploy.lock'))).toBe(false);
    expect(printed.join('')).toContain('task deploy:failed');
    // The failed release is marked, so a rollback never picks it.
    expect(fs.existsSync(path.join(deployPath, 'releases', '4', 'BAD_RELEASE'))).toBe(true);
  });

  it('keeps the lock of another deploy when a deploy fails before taking the lock', async () => {
    fs.writeFileSync(path.join(deployPath, '.dep', 'deploy.lock'), 'alice');
    task('fail_early', async () => {
      await run('exit 4');
    });
    before('deploy:lock', 'fail_early');

    const result = await deploy();

    expect(result.ok).toBe(false);
    expect(result.failedTask).toBe('fail_early');
    expect(printed.join('')).toContain('task deploy:failed');
    expect(fs.readFileSync(path.join(deployPath, '.dep', 'deploy.lock'), 'utf8')).toBe('alice');

    fs.rmSync(path.join(deployPath, '.dep', 'deploy.lock'));
  });

  it('gives the lock to only one of two deploys that take it at the same time', async () => {
    // Two hosts on the same path stand for two deploys in separate processes.
    localhost('local-2').setDeployPath(deployPath);
    const deployer = getDeployer();
    const results = await Promise.all(
      ['local', 'local-2'].map((alias) =>
        new Master(deployer).run('deploy:lock', [deployer.getHost(alias)])
      )
    );

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(printed.join('')).toContain('Deploy locked by');

    fs.rmSync(path.join(deployPath, '.dep', 'deploy.lock'));
  });

  it('never rolls back to a release that did not go live', async () => {
    set('keep_releases', 5);
    commit('index.js', 'v5');
    expect(await deploy(), printed.join('')).toEqual({ ok: true });
    expect(currentRelease()).toBe('5');

    // Without the marker, release 4 is still skipped: it never went live.
    fs.rmSync(path.join(deployPath, 'releases', '4', 'BAD_RELEASE'));

    expect(await deploy('rollback'), printed.join('')).toEqual({ ok: true });
    expect(currentRelease()).toBe('3');
  });

  it('never deletes the live release, even when it is older than the releases to keep', async () => {
    set('keep_releases', 1);

    expect(await deploy('deploy:cleanup'), printed.join('')).toEqual({ ok: true });

    expect(currentRelease()).toBe('3');
    expect(fs.readdirSync(path.join(deployPath, 'releases')).sort()).toEqual(['3', '5']);
  });

  it('refuses a keep_releases that is not a number, and deletes nothing', async () => {
    set('keep_releases', 'ten');

    const result = await deploy('deploy:cleanup');

    expect(result.ok).toBe(false);
    expect(printed.join('')).toContain('"keep_releases" option must be a whole number');
    expect(fs.readdirSync(path.join(deployPath, 'releases')).sort()).toEqual(['3', '5']);
  });

  it('masks the secret in the error of a failed command', async () => {
    task('leak', async () => {
      await run('echo "token is %secret%" >&2; exit 1', { secret: 'hunter2' });
    });

    const result = await deploy('leak');

    expect(result.ok).toBe(false);
    expect(printed.join('')).toContain('token is ****');
    expect(printed.join('')).not.toContain('hunter2');
  });

  it('keeps hidden output out of the error of a failed command', async () => {
    task('hidden_leak', async () => {
      // The value is built by the shell, so it is only in the output, not in the command.
      await run(`echo "DATABASE_PASSWORD=$(printf '%s%s' s3 cret)"; exit 1`, { hideOutput: true });
    });

    const result = await deploy('hidden_leak');

    expect(result.ok).toBe(false);
    expect(printed.join('')).not.toContain('s3cret');
  });

  it('stops without running the fail hooks when someone else holds the lock', async () => {
    fs.writeFileSync(path.join(deployPath, '.dep', 'deploy.lock'), 'alice');

    const result = await deploy();

    expect(result.ok).toBe(false);
    expect(printed.join('')).toContain('Deploy locked by alice');
    expect(printed.join('')).not.toContain('task deploy:failed');
    expect(fs.readFileSync(path.join(deployPath, '.dep', 'deploy.lock'), 'utf8')).toBe('alice');

    fs.rmSync(path.join(deployPath, '.dep', 'deploy.lock'));
  });

  it('removes the locks it took on other hosts when one host is locked', async () => {
    const otherPath = path.join(root, 'deploy-other');
    localhost('other').setDeployPath(otherPath);
    fs.writeFileSync(path.join(deployPath, '.dep', 'deploy.lock'), 'alice');

    const deployer = getDeployer();
    const result = await new Master(deployer).run('deploy', [
      deployer.getHost('local'),
      deployer.getHost('other'),
    ]);

    expect(result.ok).toBe(false);
    expect(printed.join('')).toContain('Deploy locked by alice');
    expect(fs.existsSync(path.join(otherPath, '.dep', 'deploy.lock'))).toBe(false);
    expect(fs.readFileSync(path.join(deployPath, '.dep', 'deploy.lock'), 'utf8')).toBe('alice');

    fs.rmSync(path.join(deployPath, '.dep', 'deploy.lock'));
    fs.rmSync(otherPath, { recursive: true, force: true });
  });

  it('reports a lock file it cannot create as an error, not as a lock', async () => {
    getDeployer().getHost('local').setDeployPath(path.join(root, 'missing'));

    const result = await deploy('deploy:lock');

    expect(result.ok).toBe(false);
    expect(printed.join('')).toContain('Could not create the lock file');
    expect(printed.join('')).not.toContain('Deploy locked by');
  });

  it('rolls back on a host deployed before published_releases existed', async () => {
    set('keep_releases', 5);
    commit('index.js', 'v6');
    expect(await deploy(), printed.join('')).toEqual({ ok: true });
    expect(currentRelease()).toBe('6');

    fs.rmSync(path.join(deployPath, '.dep', 'published_releases'));

    // Release 5 is marked bad by the earlier rollback, so the candidate is 3.
    expect(await deploy('rollback'), printed.join('')).toEqual({ ok: true });
    expect(currentRelease()).toBe('3');
  });

  it('runs every inline hook of a task', async () => {
    const ran: string[] = [];
    task('target', async () => {
      ran.push('target');
    });
    before('target', async () => {
      ran.push('first');
    });
    before('target', async () => {
      ran.push('second');
    });

    expect(await deploy('target'), printed.join('')).toEqual({ ok: true });
    expect(ran).toEqual(['first', 'second', 'target']);
  });

  it('keeps the directory of the task that invokes another task', async () => {
    let directory = '';
    task('inner', async () => {
      await cd(root);
    });
    task('outer', async () => {
      await cd(deployPath);
      await invoke('inner');
      directory = await run('pwd -P');
    });

    expect(await deploy('outer'), printed.join('')).toEqual({ ok: true });
    expect(directory).toBe(fs.realpathSync(deployPath));
  });

  it('stops the programs a command started when it times out', async () => {
    task('slow', async () => {
      await run('sleep 5; echo done', { timeout: 0.2 });
    });

    const started = Date.now();
    const result = await deploy('slow');

    expect(result.ok).toBe(false);
    expect(printed.join('')).toContain('timed out');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('lists releases with the current one marked', async () => {
    const result = await deploy('releases');

    expect(result, printed.join('')).toEqual({ ok: true });
    const output = printed.join('');
    expect(output).toMatch(/3 \(current\)/);
    expect(output).toContain('main');
  });
});

describe('parseKeepReleases', () => {
  it('accepts whole numbers and -1', () => {
    expect(parseKeepReleases(10)).toBe(10);
    expect(parseKeepReleases('3')).toBe(3);
    expect(parseKeepReleases(-1)).toBe(-1);
  });

  it('refuses values that would delete every release', () => {
    for (const value of ['ten', '', 0, 1.5, -2, null, undefined, Number.NaN]) {
      expect(() => parseKeepReleases(value)).toThrow('keep_releases');
    }
  });
});

describe('RunError', () => {
  it('shows the output when the error output is only whitespace', () => {
    const error = new RunError({
      host: 'local',
      command: 'false',
      exitCode: 1,
      output: 'the real reason',
      errorOutput: '\n  \n',
    });

    expect(error.message).toContain('the real reason');
  });
});
