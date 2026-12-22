import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { App, Database } from '@strapi/tests-shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp, runStrapi } from '../helpers';

/**
 * `strapi dep` comes from @strapi/deployer, which the app resolves from the workspace.
 * The deploy goes to localhost: the same shell commands a server gets over SSH, in a temp dir.
 */

let app: App;
let database: Database;
let root: string;
let repo: string;
let deployPath: string;

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: repo,
    stdio: 'pipe',
  });

/** A small project with a build script, so the Strapi recipe can install and build it. */
const writeProject = () => {
  fs.writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({
      name: 'app',
      version: '1.0.0',
      private: true,
      scripts: {
        build: `node -e "require('fs').writeFileSync('build.txt', process.env.NODE_ENV)"`,
      },
    })
  );
  fs.writeFileSync(
    path.join(repo, 'package-lock.json'),
    JSON.stringify({
      name: 'app',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: { '': { name: 'app', version: '1.0.0' } },
    })
  );
};

const commit = (content: string) => {
  fs.writeFileSync(path.join(repo, 'index.js'), content);
  git('add', '.');
  git('commit', '-m', content);
};

const dep = (...args: string[]) => runStrapi(app, ['dep', ...args, '--no-ansi'], { database });

const deployFile = () => path.join(app.dir, 'deploy.yaml');

const currentRelease = () => path.basename(fs.realpathSync(path.join(deployPath, 'current')));

describe('strapi dep', () => {
  beforeAll(async () => {
    ({ app, database } = await createApp());

    root = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-dep-cli-'));
    repo = path.join(root, 'repo');
    deployPath = path.join(root, 'deploy');
    fs.mkdirSync(repo);
    git('init', '-b', 'main');
    writeProject();
    commit('v1');
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(deployFile(), { force: true });
  });

  it('asks for a deploy file when there is none', async () => {
    const result = await dep('deploy');

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('Run "strapi dep init" to create one.');
  });

  it('creates a deploy file with init', async () => {
    const result = await dep(
      'init',
      '--no-interaction',
      '--format',
      'yaml',
      '--repository',
      repo,
      '--host',
      'cms.example.com'
    );

    expect(result.code, result.output).toBe(0);
    expect(fs.readFileSync(deployFile(), 'utf8')).toContain('restart_command');
  });

  it('writes the file given with -f, in the format of its extension', async () => {
    const file = path.join(root, 'config', 'production.yml');
    fs.mkdirSync(path.dirname(file), { recursive: true });

    const result = await dep(
      'init',
      '--no-interaction',
      '-f',
      file,
      '--repository',
      repo,
      '--host',
      'cms.example.com'
    );

    expect(result.code, result.output).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toContain('  cms.example.com:');
  });

  it('deploys to localhost with the Strapi recipe, then rolls back', async () => {
    fs.writeFileSync(
      deployFile(),
      [
        'config:',
        `  repository: ${repo}`,
        '  branch: main',
        '  check_env: false',
        `  restart_command: 'echo restarted > ${path.join(root, 'restarted.txt')}'`,
        'hosts:',
        '  local:',
        '    local: true',
        `    deploy_path: ${deployPath}`,
        '',
      ].join('\n')
    );

    const list = await dep('list');
    expect(list.code, list.output).toBe(0);
    expect(list.stdout).toContain('deploy:symlink');

    const first = await dep('deploy');
    expect(first.code, first.output).toBe(0);
    expect(first.stdout).toContain('successfully deployed!');
    expect(currentRelease()).toBe('1');
    expect(fs.readFileSync(path.join(deployPath, 'current', 'build.txt'), 'utf8')).toBe(
      'production'
    );
    expect(fs.existsSync(path.join(root, 'restarted.txt'))).toBe(true);

    commit('v2');
    const second = await dep('deploy');
    expect(second.code, second.output).toBe(0);
    expect(fs.readFileSync(path.join(deployPath, 'current', 'index.js'), 'utf8')).toBe('v2');

    const rollback = await dep('rollback');
    expect(rollback.code, rollback.output).toBe(0);
    expect(currentRelease()).toBe('1');
  });

  it('fails with a non-zero exit code when a task fails', async () => {
    fs.writeFileSync(path.join(deployPath, '.dep', 'deploy.lock'), 'alice');

    const result = await dep('deploy');

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('Deploy locked by alice');
  });

  it('has the provision tasks, in order', async () => {
    const tree = await dep('tree', 'provision');
    expect(tree.code, tree.output).toBe(0);

    const steps = [
      'provision:check',
      'provision:configure',
      'provision:firewall',
      'provision:user',
      'provision:node',
      'provision:databases',
      'provision:website',
      'provision:service',
      'provision:env',
      'provision:verify',
    ];
    const positions = steps.map((step) => tree.stdout.indexOf(step));
    expect(
      positions.every((position) => position >= 0),
      tree.stdout
    ).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('refuses a recipe import, because the Strapi recipe loads automatically', async () => {
    fs.writeFileSync(deployFile(), 'import:\n  - recipe/strapi\n');

    const result = await dep('list');

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('The Strapi recipe loads automatically');
  });
});
