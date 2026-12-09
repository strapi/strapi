import execa from 'execa';
import fse from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createStrapi } from '../create-strapi';
import { ADMIN_PASSWORD_ENV, createAdminUser, readAdminOptions } from '../utils/admin-command';
import type { Scope } from '../types';

vi.mock('execa', () => ({ default: vi.fn() }));

vi.mock('fs-extra', () => ({
  default: {
    ensureDir: vi.fn(),
    exists: vi.fn(),
    existsSync: vi.fn(),
    copy: vi.fn(),
    writeFile: vi.fn(),
    pathExists: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock('../utils/admin-command', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/admin-command')>()),
  createAdminUser: vi.fn(),
}));

vi.mock('../utils/usage', () => ({ trackUsage: vi.fn() }));
vi.mock('../utils/package-json', () => ({ createPackageJSON: vi.fn() }));
vi.mock('../utils/pnpm-config', () => ({ writePnpmWorkspaceConfig: vi.fn() }));
vi.mock('../utils/dot-env', () => ({ generateDotEnv: vi.fn(() => '') }));
vi.mock('../utils/git', () => ({ tryGitInit: vi.fn() }));
vi.mock('../utils/get-package-manager-args', () => ({
  getInstallArgs: vi.fn(async () => ({ envArgs: {}, cmdArgs: ['install'] })),
  getPackageManagerVersion: vi.fn(),
}));

const admin = { email: 'dev@example.com', password: 'Secret123', firstname: 'Kai' };

const createScope = (overrides: Partial<Scope> = {}) =>
  ({
    rootPath: '/tmp/my-app',
    name: 'my-app',
    packageManager: 'npm',
    useTypescript: true,
    useExample: false,
    installDependencies: true,
    isQuickstart: true,
    runApp: true,
    gitInit: false,
    invocation: 'human',
    admin,
    ...overrides,
  }) as Scope;

// `env` is what the child gets: execa adds `process.env` to `options.env` unless `extendEnv` is false.
type ExecaCall = { args: string[]; env: NodeJS.ProcessEnv };

describe('createStrapi with an admin user', () => {
  let execaCalls: ExecaCall[];
  let output: string[];

  const findCall = (...args: string[]) =>
    execaCalls.find((call) => args.every((arg, i) => call.args[i] === arg));

  const allOutput = () => output.join('\n');

  beforeEach(() => {
    execaCalls = [];
    output = [];

    vi.mocked(execa).mockImplementation(((
      _file: string,
      args: string[],
      options: execa.Options
    ) => {
      const env =
        options?.extendEnv === false ? { ...options.env } : { ...process.env, ...options?.env };

      execaCalls.push({ args, env });

      return Promise.resolve({});
    }) as unknown as typeof execa);

    vi.spyOn(console, 'log').mockImplementation((message) => {
      output.push(String(message));
    });
    vi.spyOn(console, 'error').mockImplementation((message) => {
      output.push(String(message));
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    process.exitCode = undefined;
    delete process.env[ADMIN_PASSWORD_ENV];
  });

  it('logs the admin email, never the password, and starts the app', async () => {
    vi.mocked(createAdminUser).mockResolvedValue({ ok: true });

    await createStrapi(createScope());

    expect(createAdminUser).toHaveBeenCalledWith(
      expect.objectContaining({ rootPath: '/tmp/my-app' }),
      admin
    );
    expect(allOutput()).toContain('Admin user created');
    expect(allOutput()).toContain(admin.email);
    expect(allOutput()).not.toContain(admin.password);
    expect(findCall('run', 'develop')).toBeDefined();
    expect(process.exitCode).toBeUndefined();
  });

  it('exits with code 1, keeps the project and does not start the app when the admin fails', async () => {
    vi.mocked(createAdminUser).mockResolvedValue({
      ok: false,
      reason: 'User with email "dev@example.com" already exists',
    });

    await createStrapi(createScope());

    expect(process.exitCode).toBe(1);
    expect(fse.remove).not.toHaveBeenCalled();
    expect(findCall('run', 'develop')).toBeUndefined();
    expect(allOutput()).toContain('The admin user was not created');
    expect(allOutput()).toContain('already exists');
    expect(allOutput()).not.toContain(admin.password);
  });

  // The command to run again keeps the email and first name that were given, and takes the
  // password on stdin, so it works without a terminal.
  it('prints a command to run again with the email and first name and --password-stdin', async () => {
    vi.mocked(createAdminUser).mockResolvedValue({ ok: false, reason: 'error' });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });

    try {
      await createStrapi(createScope());
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }

    expect(allOutput()).toContain(
      "| npx --no strapi admin:create-user --firstname='Kai' --email='dev@example.com' --password-stdin"
    );
    expect(allOutput()).not.toContain('--password=');
  });

  it('does not pass STRAPI_INITIAL_ADMIN_PASSWORD to the install or to develop', async () => {
    process.env[ADMIN_PASSWORD_ENV] = 'EnvSecret123';
    vi.mocked(createAdminUser).mockResolvedValue({ ok: true });

    // What the CLI entry does before it builds the scope.
    const result = readAdminOptions({ adminEmail: 'dev@example.com' });
    expect(result.ok && result.admin?.password).toBe('EnvSecret123');

    await createStrapi(createScope({ admin: result.ok ? result.admin : null }));

    const install = findCall('install');
    const develop = findCall('run', 'develop');

    expect(install).toBeDefined();
    expect(develop).toBeDefined();

    for (const call of [install!, develop!]) {
      expect(call.env).not.toHaveProperty(ADMIN_PASSWORD_ENV);
    }
  });

  describe('without an admin', () => {
    it('tells a person how to create one, without the line for AI agents', async () => {
      await createStrapi(createScope({ admin: null, invocation: 'human' }));

      expect(createAdminUser).not.toHaveBeenCalled();
      expect(allOutput()).toContain('No admin user yet.');
      expect(allOutput()).toContain('npx --no strapi admin:create-user');
      expect(allOutput()).toContain('--password-stdin');
      expect(allOutput()).not.toContain('--password=');
      expect(allOutput()).not.toContain('AI agents');
      expect(process.exitCode).toBeUndefined();
    });

    // Before the install, the project has no `strapi` binary: the command works only after it.
    it.each([
      ['npm', 'npm install'],
      ['yarn', 'yarn install'],
      ['pnpm', 'pnpm install'],
    ] as const)(
      'says to install the dependencies first when they are not installed (%s)',
      async (packageManager, install) => {
        await createStrapi(
          createScope({
            admin: null,
            packageManager,
            installDependencies: false,
            runApp: false,
            invocation: 'agent',
          })
        );

        const hint = allOutput().slice(allOutput().indexOf('No admin user yet.'));

        expect(hint).toContain(`install the dependencies first: ${install}`);
        expect(hint.indexOf(install)).toBeLessThan(hint.indexOf('admin:create-user'));
      }
    );

    it('does not ask to install the dependencies when they are installed', async () => {
      await createStrapi(createScope({ admin: null, invocation: 'agent' }));

      expect(allOutput()).not.toContain('install the dependencies first');
    });

    it.each(['agent', 'ci', 'unknown'] as const)(
      'adds the line for AI agents when the invocation is %s',
      async (invocation) => {
        await createStrapi(createScope({ admin: null, invocation }));

        expect(allOutput()).toContain('No admin user yet.');
        expect(allOutput()).toContain('AI agents: ask the developer');
      }
    );
  });
});
