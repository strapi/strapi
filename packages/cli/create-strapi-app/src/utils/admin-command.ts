import execa from 'execa';

import { EMAIL_REGEX } from './email-regex';
import type { AdminUser, Options, PackageManager } from '../types';

// npm needs npx to run a local binary. yarn and pnpm run the `strapi` script of the template, or
// the local binary when the script is missing, so the command also works for external templates.
// When they run the script, yarn classic and pnpm print the command line first (see
// `getFailureReason`).
const STRAPI_BIN: Record<PackageManager, [string, ...string[]]> = {
  npm: ['npx', 'strapi'],
  yarn: ['yarn', 'strapi'],
  pnpm: ['pnpm', 'strapi'],
};

export const DEFAULT_ADMIN_FIRSTNAME = 'Admin';

/**
 * create-strapi-app reads the admin password from this variable when `--admin-password` is
 * missing. Only create-strapi-app reads it: `admin:create-user` gets the password on stdin.
 * The name must not start with `STRAPI_ADMIN_`, because those variables go in the admin bundle.
 */
export const ADMIN_PASSWORD_ENV = 'STRAPI_INITIAL_ADMIN_PASSWORD';

// Same rules as `strapi admin:create-user`, checked here so a bad value fails before the project
// is created instead of after the install. The email pattern is a copy of the core one.
const getPasswordError = (password: string) => {
  if (password.length < 8) return 'must be at least 8 characters long';
  if (!/[a-z]/.test(password)) return 'must contain at least one lowercase character';
  if (!/[A-Z]/.test(password)) return 'must contain at least one uppercase character';
  if (!/\d/.test(password)) return 'must contain at least one number';
  return null;
};

// `strapi admin:create-user --password-stdin` removes one line break at the end of stdin. The same
// value is checked here, so a password read from a file with a final newline passes or fails both.
const stripFinalLineBreak = (password: string) => password.replace(/\r?\n$/, '');

// On Windows, the admin command runs through the `.cmd` file of npx, yarn or pnpm, and cmd.exe
// reads the arguments twice. cross-spawn escapes `"` for one read only, so a `"` in a value lets
// the second read run a character such as `&` as a command. Values with `"` are refused.
const hasDoubleQuote = (value: string) => value.includes('"');

export type AdminOptionsResult =
  { ok: true; admin: AdminUser | null } | { ok: false; error: string };

/**
 * Reads `--admin-email`, `--admin-password` and `--admin-firstname`. The password can also come
 * from `STRAPI_INITIAL_ADMIN_PASSWORD`, which keeps it out of the process list. No `--admin-email`
 * means no admin: the project is created without one. A password in the environment alone does
 * not ask for an admin, so a variable left set in a shell does not break other runs.
 */
export const parseAdminOptions = (
  {
    adminEmail,
    adminPassword,
    adminFirstname,
  }: Pick<Options, 'adminEmail' | 'adminPassword' | 'adminFirstname'>,
  env: NodeJS.ProcessEnv = process.env
): AdminOptionsResult => {
  const email = adminEmail?.trim();
  // Read the environment only when the flag is missing: an empty `--admin-password` must fail
  // the password rules, not fall back to the variable.
  const rawPassword = adminPassword ?? (env[ADMIN_PASSWORD_ENV] || undefined);
  const password = rawPassword === undefined ? undefined : stripFinalLineBreak(rawPassword);
  const firstname = adminFirstname?.trim() || DEFAULT_ADMIN_FIRSTNAME;

  if (email === undefined) {
    if (adminPassword !== undefined) {
      return { ok: false, error: '--admin-password needs --admin-email' };
    }

    if (adminFirstname !== undefined) {
      return { ok: false, error: '--admin-firstname needs --admin-email' };
    }

    return { ok: true, admin: null };
  }

  // A given but empty `--admin-email`, such as `--admin-email "$ADMIN_EMAIL"` with the variable
  // unset, asks for an admin: it must fail, not create a project without one.
  if (email === '') {
    return { ok: false, error: '--admin-email is empty' };
  }

  if (password === undefined) {
    return {
      ok: false,
      error: `--admin-email needs --admin-password or the ${ADMIN_PASSWORD_ENV} environment variable`,
    };
  }

  if (!EMAIL_REGEX.test(email)) {
    return { ok: false, error: `--admin-email "${email}" is not a valid email address` };
  }

  if (hasDoubleQuote(email)) {
    return { ok: false, error: '--admin-email must not contain a double quote (")' };
  }

  if (hasDoubleQuote(firstname)) {
    return { ok: false, error: '--admin-firstname must not contain a double quote (")' };
  }

  const passwordError = getPasswordError(password);

  if (passwordError) {
    return { ok: false, error: `The admin password ${passwordError}` };
  }

  return { ok: true, admin: { email: email.toLowerCase(), password, firstname } };
};

/**
 * `parseAdminOptions`, then removes the password variable from `env`. The parsed admin keeps the
 * password, and only the `admin:create-user` process gets it again (see `getCreateAdminArgs`).
 * Without this, every child process inherits it: install scripts, the seed and `develop`.
 */
export const readAdminOptions = (
  options: Pick<Options, 'adminEmail' | 'adminPassword' | 'adminFirstname'>,
  env: NodeJS.ProcessEnv = process.env
): AdminOptionsResult => {
  const result = parseAdminOptions(options, env);

  delete env[ADMIN_PASSWORD_ENV];

  return result;
};

/**
 * File, arguments and stdin that create the admin. `admin:create-user` skips its prompt when it
 * gets a value as a flag. The password goes on stdin with `--password-stdin`, never in the
 * arguments or the environment, so it is not in the process list, in an execa error message, or
 * in the environment of the processes that `admin:create-user` starts.
 */
export const getCreateAdminArgs = (packageManager: PackageManager, admin: AdminUser) => {
  const [file, ...binArgs] = STRAPI_BIN[packageManager];

  return {
    file,
    args: [
      ...binArgs,
      'admin:create-user',
      `--firstname=${admin.firstname}`,
      `--email=${admin.email}`,
      '--password-stdin',
    ],
    input: admin.password,
  };
};

/**
 * Quotes a value so sh, bash and zsh pass it as typed. Single quotes keep every character, while
 * double quotes expand `$` and `!`. A `'` inside the value closes, escapes and reopens.
 */
export const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The command to show when the project has no admin. Every value is quoted, so the shell does not
 * read `<` as a redirect, or expand `$` in a password typed between the quotes. After a failed
 * attempt, the email and first name are filled in, and the password stays a placeholder.
 *
 * Windows gets the command with no options, which asks for each value and hides the password. No
 * quoting is safe in both of its shells: PowerShell expands `$` in double quotes, and cmd.exe
 * keeps single quotes as part of the value.
 */
export const getCreateAdminCommandTemplate = (
  packageManager: PackageManager,
  admin?: Pick<AdminUser, 'email' | 'firstname'>,
  platform: NodeJS.Platform = process.platform
) =>
  [
    ...STRAPI_BIN[packageManager],
    'admin:create-user',
    ...(platform === 'win32'
      ? []
      : [
          `--firstname=${shellQuote(admin?.firstname ?? '<first name>')}`,
          `--email=${shellQuote(admin?.email ?? '<email>')}`,
          `--password=${shellQuote('<password>')}`,
        ]),
  ].join(' ');

const STACK_FRAME = /^\s*at\s/;
// The command line that yarn classic (`$ strapi ...`) and pnpm (`> strapi ...`) print before they
// run a script. It holds the first name and email, which can match `ERROR_LINE` (`Mustafa`).
const SCRIPT_ECHO = /^[$>]\s/;
const ERROR_LINE = /error|already exists|required|invalid|must/i;

/**
 * The line of the child output that best says why the admin was not created. The output ends
 * with a stack trace when the app fails to load, so the last line is often a stack frame.
 */
export const getFailureReason = (output: string) => {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !STACK_FRAME.test(line) && !SCRIPT_ECHO.test(line));

  return lines.find((line) => ERROR_LINE.test(line)) ?? lines.at(-1) ?? 'unknown error';
};

export type CreateAdminResult = { ok: true } | { ok: false; reason: string };

type Run = (
  file: string,
  args: string[],
  options: execa.Options
) => Promise<unknown> | execa.ExecaChildProcess;

/** Runs `strapi admin:create-user` in the new project. */
export const createAdminUser = async (
  { packageManager, rootPath }: { packageManager: PackageManager; rootPath: string },
  admin: AdminUser,
  run: Run = execa
): Promise<CreateAdminResult> => {
  const { file, args, input } = getCreateAdminArgs(packageManager, admin);

  try {
    // stdin holds only the password and then ends, so nothing can wait for an answer.
    await run(file, args, { cwd: rootPath, input, all: true });

    return { ok: true };
  } catch (error) {
    const { all, originalMessage, code } = error as Partial<execa.ExecaError> & { code?: string };

    // The child output says why it failed. When the command cannot start (for example `ENOENT`),
    // there is no output, so use the error of the spawn. `message` and `shortMessage` hold the
    // command line, which is not needed here.
    if (all?.trim()) {
      return { ok: false, reason: getFailureReason(all) };
    }

    return { ok: false, reason: originalMessage || code || 'unknown error' };
  }
};
