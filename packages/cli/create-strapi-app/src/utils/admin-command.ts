import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

import execa from 'execa';

import { EMAIL_REGEX } from './email-regex';
import type { AdminUser, Options, PackageManager } from '../types';

// The command shown to the developer. create-strapi-app itself runs the installed binary with Node
// (see `resolveStrapiBin`), so a `strapi` script of the template cannot replace the command.
// `npx --no` runs only the `strapi` binary of the project: without `--no`, npx installs and runs
// the `strapi` package of the registry when the project has no such binary, for example before
// its dependencies are installed.
const STRAPI_BIN: Record<PackageManager, [string, ...string[]]> = {
  npm: ['npx', '--no', 'strapi'],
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
  // The login form removes line breaks, so an admin created with one could not log in.
  // `Secret1\r` from a CRLF file and a second line break end up here.
  if (/[\r\n]/.test(password)) return 'must not contain line breaks';
  return null;
};

// `strapi admin:create-user --password-stdin` removes one line break at the end of stdin. The
// password is checked without it, and goes to stdin as it was given, so that the line break is
// removed once only: both processes then check and store the same value.
const stripFinalLineBreak = (password: string) => password.replace(/\r?\n$/, '');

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
  const password = adminPassword ?? (env[ADMIN_PASSWORD_ENV] || undefined);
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

  const passwordError = getPasswordError(stripFinalLineBreak(password));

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
 * The `strapi` binary of the `@strapi/strapi` package installed in the project. Running it with
 * Node skips the package manager: with yarn or pnpm, `strapi` would run the `strapi` script of a
 * template when it has one, and that script can exit with 0 without creating the admin. Node also
 * gets the arguments as they are, with no shell, on every platform.
 */
export const resolveStrapiBin = (rootPath: string) => {
  // createRequire needs an absolute path. A program can call createStrapi with a relative one.
  const requireFromProject = createRequire(join(resolve(rootPath), 'package.json'));
  const packageJsonPath = requireFromProject.resolve('@strapi/strapi/package.json');
  const { bin } = requireFromProject(packageJsonPath) as {
    bin?: string | Record<string, string>;
  };
  const binPath = typeof bin === 'string' ? bin : bin?.strapi;

  if (!binPath) {
    throw new Error(`${packageJsonPath} has no strapi binary`);
  }

  return join(dirname(packageJsonPath), binPath);
};

/**
 * File, arguments and stdin that create the admin. `admin:create-user` skips its prompt when it
 * gets a value as a flag. The password goes on stdin with `--password-stdin`, never in the
 * arguments or the environment, so it is not in the process list, in an execa error message, or
 * in the environment of the processes that `admin:create-user` starts.
 */
export const getCreateAdminArgs = (strapiBin: string, admin: AdminUser) => {
  return {
    file: process.execPath,
    args: [
      strapiBin,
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
 * Quotes a value so PowerShell passes it as typed. Single quotes keep every character. PowerShell
 * reads U+0027 and also U+2018, U+2019, U+201A and U+201B as single quotes, so each of them inside
 * the value is written twice.
 */
export const powerShellQuote = (value: string) => `'${value.replace(/['\u2018-\u201B]/g, '$&$&')}'`;

/**
 * Windows PowerShell 5.1 encodes what it pipes to a program with `$OutputEncoding`, which is
 * US-ASCII by default, so a non-ASCII password would reach `--password-stdin` changed. UTF-8
 * without a byte order mark sends it as typed.
 */
const POWERSHELL_UTF8_PIPE = '$OutputEncoding = [System.Text.UTF8Encoding]::new($false);';

/**
 * The command with no options. On a terminal, it asks for each value and hides the password, so
 * the password is not in the shell history.
 */
export const getCreateAdminPromptCommand = (packageManager: PackageManager) =>
  [...STRAPI_BIN[packageManager], 'admin:create-user'].join(' ');

/**
 * The command to show when the project has no admin, or to run again after a failed attempt.
 * The password goes on stdin with `--password-stdin`, so it is not an argument of the command:
 * yarn and pnpm print the command line of the `strapi` script, and an argument would be printed
 * with it. The command takes every value, so it also works without a terminal. After a failed
 * attempt, the email and first name are filled in, and the password stays a placeholder.
 *
 * Every value is quoted, so the shell does not read `<` as a redirect, or expand `$` in a
 * password typed between the quotes. Windows gets the PowerShell form: cmd.exe keeps single
 * quotes as part of the value, and PowerShell expands `$` in double quotes.
 */
export const getCreateAdminCommandTemplate = (
  packageManager: PackageManager,
  admin?: Pick<AdminUser, 'email' | 'firstname'>,
  platform: NodeJS.Platform = process.platform
) => {
  const command = getCreateAdminPromptCommand(packageManager);
  const firstname = admin?.firstname ?? '<first name>';
  const email = admin?.email ?? '<email>';

  if (platform === 'win32') {
    return [
      POWERSHELL_UTF8_PIPE,
      `${powerShellQuote('<password>')} |`,
      command,
      `--firstname ${powerShellQuote(firstname)}`,
      `--email ${powerShellQuote(email)}`,
      '--password-stdin',
    ].join(' ');
  }

  return [
    `printf '%s' ${shellQuote('<password>')} |`,
    command,
    `--firstname=${shellQuote(firstname)}`,
    `--email=${shellQuote(email)}`,
    '--password-stdin',
  ].join(' ');
};

const STACK_FRAME = /^\s*at\s/;
const ERROR_LINE = /error|already exists|required|invalid|must/i;

/**
 * The line of the child output that best says why the admin was not created. The output ends
 * with a stack trace when the app fails to load, so the last line is often a stack frame.
 */
export const getFailureReason = (output: string) => {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !STACK_FRAME.test(line));

  return lines.find((line) => ERROR_LINE.test(line)) ?? lines.at(-1) ?? 'unknown error';
};

export type CreateAdminResult = { ok: true } | { ok: false; reason: string };

export type Run = (
  file: string,
  args: string[],
  options: execa.Options
) => Promise<unknown> | execa.ExecaChildProcess;

/** Runs `strapi admin:create-user` in the new project. */
export const createAdminUser = async (
  { rootPath }: { rootPath: string },
  admin: AdminUser,
  {
    run = execa,
    resolveBin = resolveStrapiBin,
  }: { run?: Run; resolveBin?: typeof resolveStrapiBin } = {}
): Promise<CreateAdminResult> => {
  let strapiBin: string;

  try {
    strapiBin = resolveBin(rootPath);
  } catch {
    return { ok: false, reason: 'the @strapi/strapi package is not installed in the project' };
  }

  const { file, args, input } = getCreateAdminArgs(strapiBin, admin);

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
