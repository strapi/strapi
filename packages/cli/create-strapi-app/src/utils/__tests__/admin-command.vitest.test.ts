import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  createAdminUser,
  getCreateAdminArgs,
  getCreateAdminCommandTemplate,
  getCreateAdminPromptCommand,
  getFailureReason,
  parseAdminOptions,
  readAdminOptions,
  resolveStrapiBin,
} from '../admin-command';
import type { Run } from '../admin-command';

const noEnv = {};

describe('parseAdminOptions', () => {
  it('returns no admin when no admin flag is passed', () => {
    expect(parseAdminOptions({}, noEnv)).toEqual({ ok: true, admin: null });
  });

  it('returns no admin when only STRAPI_INITIAL_ADMIN_PASSWORD is set', () => {
    expect(parseAdminOptions({}, { STRAPI_INITIAL_ADMIN_PASSWORD: 'Secret123' })).toEqual({
      ok: true,
      admin: null,
    });
  });

  it('returns the admin, with a default first name and a lowercase email', () => {
    expect(
      parseAdminOptions({ adminEmail: 'Dev@Example.com', adminPassword: 'Secret123' }, noEnv)
    ).toEqual({
      ok: true,
      admin: { email: 'dev@example.com', password: 'Secret123', firstname: 'Admin' },
    });
  });

  it('keeps the first name when it is passed', () => {
    const result = parseAdminOptions(
      { adminEmail: 'dev@example.com', adminPassword: 'Secret123', adminFirstname: 'Kai' },
      noEnv
    );

    expect(result).toEqual({
      ok: true,
      admin: { email: 'dev@example.com', password: 'Secret123', firstname: 'Kai' },
    });
  });

  it('reads the password from STRAPI_INITIAL_ADMIN_PASSWORD', () => {
    const result = parseAdminOptions(
      { adminEmail: 'dev@example.com' },
      { STRAPI_INITIAL_ADMIN_PASSWORD: 'EnvSecret123' }
    );

    expect(result).toEqual({
      ok: true,
      admin: { email: 'dev@example.com', password: 'EnvSecret123', firstname: 'Admin' },
    });
  });

  it('uses --admin-password over STRAPI_INITIAL_ADMIN_PASSWORD', () => {
    const result = parseAdminOptions(
      { adminEmail: 'dev@example.com', adminPassword: 'FlagSecret123' },
      { STRAPI_INITIAL_ADMIN_PASSWORD: 'EnvSecret123' }
    );

    expect(result.ok && result.admin?.password).toBe('FlagSecret123');
  });

  it('rejects an empty --admin-password instead of using STRAPI_INITIAL_ADMIN_PASSWORD', () => {
    const result = parseAdminOptions(
      { adminEmail: 'dev@example.com', adminPassword: '' },
      { STRAPI_INITIAL_ADMIN_PASSWORD: 'EnvSecret123' }
    );

    expect(result.ok === false && result.error).toContain('at least 8 characters');
  });

  // For example `--admin-email "$ADMIN_EMAIL"` with the variable unset.
  it.each([
    [{ adminEmail: '' }, { STRAPI_INITIAL_ADMIN_PASSWORD: 'Secret123' }],
    [{ adminEmail: '  ', adminPassword: 'Secret123' }, noEnv],
    [{ adminEmail: '' }, noEnv],
  ])('rejects an empty --admin-email %o', (options, env) => {
    const result = parseAdminOptions(options, env);

    expect(result.ok === false && result.error).toBe('--admin-email is empty');
  });

  it('rejects an empty --admin-password without --admin-email', () => {
    const result = parseAdminOptions({ adminPassword: '' }, noEnv);

    expect(result.ok === false && result.error).toContain('--admin-password needs --admin-email');
  });

  it.each([
    [{ adminEmail: 'dev@example.com' }, '--admin-email needs --admin-password'],
    [{ adminPassword: 'Secret123' }, '--admin-password needs --admin-email'],
    [{ adminFirstname: 'Kai' }, '--admin-firstname needs --admin-email'],
    [{ adminEmail: 'not-an-email', adminPassword: 'Secret123' }, 'is not a valid email address'],
    [{ adminEmail: 'dev@example.com', adminPassword: 'Sec1' }, 'at least 8 characters'],
    [{ adminEmail: 'dev@example.com', adminPassword: 'SECRET123' }, 'lowercase'],
    [{ adminEmail: 'dev@example.com', adminPassword: 'secret123' }, 'uppercase'],
    [{ adminEmail: 'dev@example.com', adminPassword: 'SecretPass' }, 'number'],
  ])('rejects %o', (options, message) => {
    const result = parseAdminOptions(options, noEnv);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain(message);
  });

  // `strapi admin:create-user` rejects these, so the CLI must reject them before the install.
  it.each(['a.@x.com', 'a@x..com', 'a@-x.com', 'a@x.com.', 'a@x.1com'])(
    'rejects %s like admin:create-user does',
    (adminEmail) => {
      const result = parseAdminOptions({ adminEmail, adminPassword: 'Secret123' }, noEnv);

      expect(result.ok === false && result.error).toContain('is not a valid email address');
    }
  );

  // The admin command runs with Node and no shell, so the value cannot run a command.
  it('accepts a double quote in the first name', () => {
    const result = parseAdminOptions(
      { adminEmail: 'dev@example.com', adminPassword: 'Secret123', adminFirstname: 'K"&calc' },
      noEnv
    );

    expect(result.ok && result.admin?.firstname).toBe('K"&calc');
  });

  // `admin:create-user --password-stdin` removes one final line break. The password is checked
  // without it and kept as given, so the child removes the line break once and stores the value
  // that was checked here.
  it.each(['Secret12\n', 'Secret12\r\n'])(
    'checks the password %j without its final line break and keeps it as given',
    (password) => {
      expect(
        parseAdminOptions(
          { adminEmail: 'dev@example.com' },
          { STRAPI_INITIAL_ADMIN_PASSWORD: password }
        )
      ).toEqual({
        ok: true,
        admin: { email: 'dev@example.com', password, firstname: 'Admin' },
      });
    }
  );

  it('rejects a 7-character password with a final line break', () => {
    const result = parseAdminOptions(
      { adminEmail: 'dev@example.com', adminPassword: 'Secret1\n' },
      noEnv
    );

    expect(result.ok === false && result.error).toContain('at least 8 characters');
  });

  // Only one line break is removed, here and in the child. What is left must not hold a line
  // break: the login form cannot send one, so the admin could not log in. `Secret12\r` is what
  // `$(cat file)` keeps from a file with CRLF line endings.
  it.each(['Secret1\n\n', 'Secret1\r\n\r\n', 'Secret12\r'])(
    'rejects the password %j, which keeps a line break',
    (adminPassword) => {
      const result = parseAdminOptions({ adminEmail: 'dev@example.com', adminPassword }, noEnv);

      expect(result.ok === false && result.error).toBe(
        'The admin password must not contain line breaks'
      );
    }
  );

  // Same rule as `strapi admin:create-user`, which accepts a tab.
  it('accepts a tab in the password', () => {
    const result = parseAdminOptions(
      { adminEmail: 'dev@example.com', adminPassword: 'Secret\t12' },
      noEnv
    );

    expect(result.ok && result.admin?.password).toBe('Secret\t12');
  });
});

describe('readAdminOptions', () => {
  it('removes STRAPI_INITIAL_ADMIN_PASSWORD from the environment and keeps it on the admin', () => {
    const env: NodeJS.ProcessEnv = { STRAPI_INITIAL_ADMIN_PASSWORD: 'EnvSecret123', OTHER: 'kept' };

    const result = readAdminOptions({ adminEmail: 'dev@example.com' }, env);

    expect(result.ok && result.admin?.password).toBe('EnvSecret123');
    expect(env).toEqual({ OTHER: 'kept' });
  });

  it('removes the variable when no admin is asked for, or when the flags are invalid', () => {
    const noAdminEnv: NodeJS.ProcessEnv = { STRAPI_INITIAL_ADMIN_PASSWORD: 'EnvSecret123' };
    const invalidEnv: NodeJS.ProcessEnv = { STRAPI_INITIAL_ADMIN_PASSWORD: 'EnvSecret123' };

    expect(readAdminOptions({}, noAdminEnv)).toEqual({ ok: true, admin: null });
    expect(readAdminOptions({ adminEmail: 'not-an-email' }, invalidEnv).ok).toBe(false);
    expect(noAdminEnv).toEqual({});
    expect(invalidEnv).toEqual({});
  });
});

describe('resolveStrapiBin', () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const createProject = (bin: unknown) => {
    const rootPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csa-strapi-bin-')));
    tempDirs.push(rootPath);
    const strapiDir = path.join(rootPath, 'node_modules', '@strapi', 'strapi');
    fs.mkdirSync(strapiDir, { recursive: true });
    fs.writeFileSync(path.join(strapiDir, 'package.json'), JSON.stringify({ bin }));
    // A template script with the same name must not be used.
    fs.writeFileSync(
      path.join(rootPath, 'package.json'),
      JSON.stringify({ scripts: { strapi: 'exit 0' } })
    );
    return { rootPath, strapiDir };
  };

  it.each(['./bin/strapi.js', { strapi: './bin/strapi.js' }])(
    'returns the binary of the installed @strapi/strapi (bin: %o)',
    (bin) => {
      const { rootPath, strapiDir } = createProject(bin);

      expect(resolveStrapiBin(rootPath)).toBe(path.join(strapiDir, 'bin', 'strapi.js'));
    }
  );

  it('accepts a root path relative to the current folder', () => {
    const { rootPath, strapiDir } = createProject('./bin/strapi.js');

    expect(resolveStrapiBin(path.relative(process.cwd(), rootPath))).toBe(
      path.join(strapiDir, 'bin', 'strapi.js')
    );
  });

  it('throws when @strapi/strapi is not installed', () => {
    const rootPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csa-strapi-bin-')));
    tempDirs.push(rootPath);

    expect(() => resolveStrapiBin(rootPath)).toThrow();
  });
});

describe('getCreateAdminArgs', () => {
  const admin = { email: 'dev@example.com', password: 'Secret 123', firstname: 'Kai' };
  const strapiBin = '/tmp/my-app/node_modules/@strapi/strapi/bin/strapi.js';

  it('runs the strapi binary with Node, not through a package manager', () => {
    expect(getCreateAdminArgs(strapiBin, admin)).toEqual({
      file: process.execPath,
      args: [
        strapiBin,
        'admin:create-user',
        '--firstname=Kai',
        '--email=dev@example.com',
        '--password-stdin',
      ],
      input: 'Secret 123',
    });
  });

  it('puts the password on stdin only, never in the arguments or the environment', () => {
    const result = getCreateAdminArgs(strapiBin, admin);

    expect(result.args.join(' ')).not.toContain(admin.password);
    expect(result).not.toHaveProperty('env');
  });
});

describe('getCreateAdminCommandTemplate', () => {
  // The password goes on stdin, so it is not an argument of the command, and yarn and pnpm do not
  // print it when they show the command line of the `strapi` script. Single quotes: bash and zsh
  // expand `$` and `!` inside double quotes.
  it('pipes the password to --password-stdin, with every value as a single-quoted placeholder', () => {
    expect(getCreateAdminCommandTemplate('npm', undefined, 'linux')).toBe(
      "printf '%s' '<password>' | npx --no strapi admin:create-user --firstname='<first name>' --email='<email>' --password-stdin"
    );
  });

  it('fills in the email and first name, quoted for the shell, and keeps the password hidden', () => {
    expect(
      getCreateAdminCommandTemplate(
        'yarn',
        { email: "o'neil@example.com", firstname: 'Kai Lee' },
        'darwin'
      )
    ).toBe(
      `printf '%s' '<password>' | yarn strapi admin:create-user --firstname='Kai Lee' --email='o'\\''neil@example.com' --password-stdin`
    );
  });

  // Without `--no`, npx installs and runs the `strapi` package of the registry when the project
  // has no `strapi` binary, for example before its dependencies are installed.
  it.each(['linux', 'win32'] as const)(
    'runs only the strapi binary of the project with npx (%s)',
    (platform) => {
      expect(getCreateAdminCommandTemplate('npm', undefined, platform)).toContain(
        'npx --no strapi admin:create-user'
      );
    }
  );

  // PowerShell keeps every character between single quotes, and a quote is written twice. The
  // command takes the email and first name, so it works without a terminal. Windows PowerShell
  // 5.1 encodes what it pipes to a program with `$OutputEncoding`, which is US-ASCII by default,
  // so the command first sets it to UTF-8 without a byte order mark.
  it.each([
    [
      undefined,
      "$OutputEncoding = [System.Text.UTF8Encoding]::new($false); '<password>' | npx --no strapi admin:create-user --firstname '<first name>' --email '<email>' --password-stdin",
    ],
    [
      { email: "o'neil@example.com", firstname: 'Kai' },
      "$OutputEncoding = [System.Text.UTF8Encoding]::new($false); '<password>' | npx --no strapi admin:create-user --firstname 'Kai' --email 'o''neil@example.com' --password-stdin",
    ],
  ])('quotes the values for PowerShell on Windows (%o)', (admin, expected) => {
    expect(getCreateAdminCommandTemplate('npm', admin, 'win32')).toBe(expected);
  });

  // PowerShell also reads U+2018, U+2019, U+201A and U+201B as single quotes.
  it.each(['\u2018', '\u2019', '\u201A', '\u201B'])(
    'writes the PowerShell quote %j twice on Windows',
    (quote) => {
      expect(
        getCreateAdminCommandTemplate(
          'npm',
          { email: 'dev@example.com', firstname: `D${quote}Angelo` },
          'win32'
        )
      ).toContain(`--firstname 'D${quote}${quote}Angelo'`);
    }
  );

  it.each([
    ['npm', 'linux'],
    ['yarn', 'darwin'],
    ['pnpm', 'win32'],
  ] as const)('never passes the password as an argument (%s, %s)', (packageManager, platform) => {
    const command = getCreateAdminCommandTemplate(
      packageManager,
      { email: 'dev@example.com', firstname: 'Kai' },
      platform
    );

    expect(command).not.toContain('--password=');
    expect(command).toMatch(/--password-stdin$/);
  });
});

describe('getCreateAdminPromptCommand', () => {
  it.each([
    ['npm', 'npx --no strapi admin:create-user'],
    ['yarn', 'yarn strapi admin:create-user'],
    ['pnpm', 'pnpm strapi admin:create-user'],
  ] as const)('is the command with no options for %s', (packageManager, expected) => {
    expect(getCreateAdminPromptCommand(packageManager)).toBe(expected);
  });
});

describe('getFailureReason', () => {
  it('returns the error line, not the stack frames after it', () => {
    const output = [
      '[2026-11-25 10:00:00.000] debug: Making request for https://analytics.strapi.io',
      'Error: Could not load js config file /app/config/server.js',
      '    at loadJsFile (/app/node_modules/@strapi/core/dist/utils/load-config-file.js:18:24)',
      '    at Array.reduce (<anonymous>)',
      '',
    ].join('\n');

    expect(getFailureReason(output)).toBe(
      'Error: Could not load js config file /app/config/server.js'
    );
  });

  it('returns the admin:create-user message', () => {
    expect(getFailureReason('User with email "dev@example.com" already exists\n')).toBe(
      'User with email "dev@example.com" already exists'
    );
  });

  it('falls back to the last line, then to a default', () => {
    expect(getFailureReason('first\nlast\n')).toBe('last');
    expect(getFailureReason('')).toBe('unknown error');
  });
});

describe('createAdminUser', () => {
  const scope = { rootPath: '/tmp/my-app' };
  const admin = { email: 'dev@example.com', password: 'Secret123', firstname: 'Kai' };
  const strapiBin = '/tmp/my-app/node_modules/@strapi/strapi/bin/strapi.js';
  const resolveBin = vi.fn(() => strapiBin);
  const create = (run: Run) => createAdminUser(scope, admin, { run, resolveBin });

  it('runs admin:create-user in the project, with the password as the only stdin', async () => {
    const run = vi.fn<Run>().mockResolvedValue({});

    await expect(create(run)).resolves.toEqual({ ok: true });

    expect(resolveBin).toHaveBeenCalledWith('/tmp/my-app');
    expect(run).toHaveBeenCalledWith(
      process.execPath,
      [
        strapiBin,
        'admin:create-user',
        '--firstname=Kai',
        '--email=dev@example.com',
        '--password-stdin',
      ],
      expect.objectContaining({ cwd: '/tmp/my-app', input: 'Secret123' })
    );
    expect(run.mock.calls[0][2]).not.toHaveProperty('env');
  });

  it('returns the reason from the child output when the command fails', async () => {
    const run = vi.fn<Run>().mockRejectedValue(
      Object.assign(new Error('Command failed: node strapi.js admin:create-user'), {
        all: 'User with email "dev@example.com" already exists',
      })
    );

    await expect(create(run)).resolves.toEqual({
      ok: false,
      reason: 'User with email "dev@example.com" already exists',
    });
  });

  it('returns the spawn error when the command cannot start', async () => {
    const run = vi.fn<Run>().mockRejectedValue(
      Object.assign(new Error('Command failed with ENOENT: node strapi.js admin:create-user'), {
        all: '',
        originalMessage: 'spawn node ENOENT',
        code: 'ENOENT',
      })
    );

    await expect(create(run)).resolves.toEqual({
      ok: false,
      reason: 'spawn node ENOENT',
    });
  });

  it('fails without running a command when @strapi/strapi is not installed', async () => {
    const run = vi.fn<Run>();
    const result = await createAdminUser(scope, admin, {
      run,
      resolveBin() {
        throw new Error("Cannot find module '@strapi/strapi/package.json'");
      },
    });

    expect(result).toEqual({
      ok: false,
      reason: 'the @strapi/strapi package is not installed in the project',
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('returns the error code when there is no message', async () => {
    const run = vi.fn<Run>().mockRejectedValue(Object.assign(new Error(), { code: 'EACCES' }));

    await expect(create(run)).resolves.toEqual({
      ok: false,
      reason: 'EACCES',
    });
  });
});
