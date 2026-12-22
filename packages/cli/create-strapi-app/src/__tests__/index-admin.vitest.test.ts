import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Scope } from '../types';

// The CLI entry (`run`) with everything after the option checks mocked: these tests check what
// `run` puts on the scope and in `process.env` before `createStrapi` starts any child process.

const createStrapiCalls: Array<{ scope: Scope; env: NodeJS.ProcessEnv }> = [];

vi.mock('../create-strapi', () => ({
  createStrapi: vi.fn(async (scope: Scope) => {
    createStrapiCalls.push({ scope, env: { ...process.env } });
  }),
}));

vi.mock('../prompts', () => ({
  directory: vi.fn(),
  typescript: vi.fn(async () => true),
  example: vi.fn(async () => false),
  gitInit: vi.fn(async () => false),
  installDependencies: vi.fn(async () => true),
}));

vi.mock('../utils/check-requirements', () => ({ checkNodeRequirements: vi.fn() }));
vi.mock('../utils/check-install-path', () => ({
  checkInstallPath: vi.fn(async (directory: string) => `/tmp/${directory}`),
}));
vi.mock('../utils/database', () => ({
  getDatabaseInfos: vi.fn(async () => ({ client: 'sqlite' })),
  addDatabaseDependencies: vi.fn(),
}));
vi.mock('../utils/invocation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/invocation')>()),
  detectInvocation: vi.fn(async () => ({ invocation: 'human', agentName: null })),
}));
vi.mock('../utils/usage', () => ({ trackError: vi.fn() }));

const ENV = 'STRAPI_INITIAL_ADMIN_PASSWORD';

// `run` parses with a module-level commander instance, so each test loads a fresh module.
const runCli = async (...args: string[]) => {
  const { run } = await import('../index');

  return run(['node', 'create-strapi-app', ...args]);
};

describe('create-strapi-app entry with the admin flags', () => {
  let errors: string[];

  beforeEach(() => {
    vi.resetModules();
    createStrapiCalls.length = 0;
    errors = [];

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((message) => {
      errors.push(String(message));
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as typeof process.exit);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env[ENV];
  });

  it('puts the admin on the scope and removes the password variable before createStrapi', async () => {
    process.env[ENV] = 'EnvSecret123';

    await runCli('my-app', '--non-interactive', '--admin-email=Dev@Example.com');

    expect(createStrapiCalls).toHaveLength(1);

    const [{ scope, env }] = createStrapiCalls;

    expect(scope.admin).toEqual({
      email: 'dev@example.com',
      password: 'EnvSecret123',
      firstname: 'Admin',
    });
    expect(env).not.toHaveProperty(ENV);
  });

  // A package manager can write its command line to a log file (npm keeps one in ~/.npm/_logs),
  // so the help points to the environment variable for the password.
  it('says in --help that package managers can log --admin-password', async () => {
    let help = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      help += chunk;
      return true;
    }) as typeof process.stdout.write);

    await expect(runCli('--help')).rejects.toThrow('exit 0');

    const text = help.replace(/\s+/g, ' ');

    expect(text).toContain(
      'Package managers can write the command line, with this password, to their logs'
    );
    expect(text).toContain('Prefer the STRAPI_INITIAL_ADMIN_PASSWORD environment variable');
  });

  it('removes the password variable when no admin is asked for', async () => {
    process.env[ENV] = 'EnvSecret123';

    await runCli('my-app', '--non-interactive');

    const [{ scope, env }] = createStrapiCalls;

    expect(scope.admin).toBeNull();
    expect(env).not.toHaveProperty(ENV);
  });

  it('stops before scaffolding when the install prompt is declined', async () => {
    const prompts = await import('../prompts');
    vi.mocked(prompts.installDependencies).mockResolvedValue(false);

    await expect(
      runCli(
        'my-app',
        '--interactive',
        '--admin-email=dev@example.com',
        '--admin-password=Secret123'
      )
    ).rejects.toThrow('exit 1');

    expect(prompts.installDependencies).toHaveBeenCalled();
    expect(errors.join('\n')).toContain('is created with the installed dependencies');
    expect(createStrapiCalls).toHaveLength(0);
  });

  it('stops before scaffolding when --admin-email is empty', async () => {
    await expect(
      runCli('my-app', '--non-interactive', '--admin-email=', '--admin-password=Secret123')
    ).rejects.toThrow('exit 1');

    expect(errors.join('\n')).toContain('--admin-email is empty');
    expect(createStrapiCalls).toHaveLength(0);
  });
});
