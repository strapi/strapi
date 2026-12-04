import { describe, expect, it, vi } from 'vitest';

import {
  createAdminUser,
  getCreateAdminArgs,
  getCreateAdminCommandTemplate,
  getFailureReason,
  parseAdminOptions,
  readAdminOptions,
} from '../admin-command';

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

  // On Windows, cmd.exe reads the arguments twice, and a `"` lets `&` run a second command.
  it.each([
    [{ adminEmail: '"x&calc"@example.com', adminPassword: 'Secret123' }, '--admin-email'],
    [
      { adminEmail: 'dev@example.com', adminPassword: 'Secret123', adminFirstname: 'K"&calc' },
      '--admin-firstname',
    ],
  ])('rejects a double quote in %o', (options, flag) => {
    const result = parseAdminOptions(options, noEnv);

    expect(result.ok === false && result.error).toBe(`${flag} must not contain a double quote (")`);
  });

  // `admin:create-user --password-stdin` removes one final line break, so the CLI checks the same
  // value. Otherwise 8 characters and a newline pass here, then fail after the install.
  it.each(['Secret12\n', 'Secret12\r\n'])(
    'removes one final line break from the password %j',
    (password) => {
      expect(
        parseAdminOptions(
          { adminEmail: 'dev@example.com' },
          { STRAPI_INITIAL_ADMIN_PASSWORD: password }
        )
      ).toEqual({
        ok: true,
        admin: { email: 'dev@example.com', password: 'Secret12', firstname: 'Admin' },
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

describe('getCreateAdminArgs', () => {
  const admin = { email: 'dev@example.com', password: 'Secret 123', firstname: 'Kai' };

  it.each([
    ['npm', 'npx'],
    ['yarn', 'yarn'],
    ['pnpm', 'pnpm'],
  ] as const)('runs the local strapi binary with %s', (packageManager, file) => {
    expect(getCreateAdminArgs(packageManager, admin)).toEqual({
      file,
      args: [
        'strapi',
        'admin:create-user',
        '--firstname=Kai',
        '--email=dev@example.com',
        '--password-stdin',
      ],
      input: 'Secret 123',
    });
  });

  it('puts the password on stdin only, never in the arguments or the environment', () => {
    const result = getCreateAdminArgs('npm', admin);

    expect(result.args.join(' ')).not.toContain(admin.password);
    expect(result).not.toHaveProperty('env');
  });
});

describe('getCreateAdminCommandTemplate', () => {
  // Single quotes: bash and zsh expand `$` and `!` inside double quotes, so a password typed
  // between double quotes would not be the password that is stored.
  it('shows every value as a single-quoted placeholder', () => {
    expect(getCreateAdminCommandTemplate('npm', undefined, 'linux')).toBe(
      "npx strapi admin:create-user --firstname='<first name>' --email='<email>' --password='<password>'"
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
      `yarn strapi admin:create-user --firstname='Kai Lee' --email='o'\\''neil@example.com' --password='<password>'`
    );
  });

  // PowerShell expands `$` in double quotes, and cmd.exe keeps single quotes in the value. The
  // command with no options asks for each value instead.
  it.each([undefined, { email: 'dev@example.com', firstname: 'Kai' }])(
    'shows the command with no options on Windows (%o)',
    (admin) => {
      expect(getCreateAdminCommandTemplate('npm', admin, 'win32')).toBe(
        'npx strapi admin:create-user'
      );
    }
  );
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

  // yarn classic and pnpm print the script command line first. It holds the first name, which can
  // match the error pattern (`Mustafa` contains `must`).
  it.each([
    '$ strapi admin:create-user --firstname=Mustafa --email=dev@example.com --password-stdin',
    '> strapi "admin:create-user" "--firstname=Mustafa" "--email=dev@example.com" "--password-stdin"',
  ])('skips the command line that the package manager prints: %s', (echo) => {
    const output = [
      '> my-app@0.1.0 strapi /home/dev/my-app',
      echo,
      'User with email "dev@example.com" already exists',
      'error Command failed with exit code 1.',
    ].join('\n');

    expect(getFailureReason(output)).toBe('User with email "dev@example.com" already exists');
  });

  it('falls back to the last line, then to a default', () => {
    expect(getFailureReason('first\nlast\n')).toBe('last');
    expect(getFailureReason('')).toBe('unknown error');
  });
});

describe('createAdminUser', () => {
  const scope = { packageManager: 'npm' as const, rootPath: '/tmp/my-app' };
  const admin = { email: 'dev@example.com', password: 'Secret123', firstname: 'Kai' };

  it('runs admin:create-user in the project, with the password as the only stdin', async () => {
    const run = vi.fn().mockResolvedValue({});

    await expect(createAdminUser(scope, admin, run)).resolves.toEqual({ ok: true });

    expect(run).toHaveBeenCalledWith(
      'npx',
      [
        'strapi',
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
    const run = vi.fn().mockRejectedValue(
      Object.assign(new Error('Command failed: npx strapi admin:create-user'), {
        all: 'User with email "dev@example.com" already exists',
      })
    );

    await expect(createAdminUser(scope, admin, run)).resolves.toEqual({
      ok: false,
      reason: 'User with email "dev@example.com" already exists',
    });
  });

  it('returns the spawn error when the command cannot start', async () => {
    const run = vi.fn().mockRejectedValue(
      Object.assign(new Error('Command failed with ENOENT: npx strapi admin:create-user'), {
        all: '',
        originalMessage: 'spawn npx ENOENT',
        code: 'ENOENT',
      })
    );

    await expect(createAdminUser(scope, admin, run)).resolves.toEqual({
      ok: false,
      reason: 'spawn npx ENOENT',
    });
  });

  it('returns the error code when there is no message', async () => {
    const run = vi.fn().mockRejectedValue(Object.assign(new Error(), { code: 'EACCES' }));

    await expect(createAdminUser(scope, admin, run)).resolves.toEqual({
      ok: false,
      reason: 'EACCES',
    });
  });
});
