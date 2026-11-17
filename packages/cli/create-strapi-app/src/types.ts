import type { Invocation } from './utils/invocation';

export interface Options {
  agent?: string;
  useNpm?: boolean;
  usePnpm?: boolean;
  useYarn?: boolean;
  quickstart?: boolean;
  run?: boolean;
  dbclient?: DBClient;
  skipDb?: boolean;
  dbhost?: string;
  dbport?: string;
  dbname?: string;
  dbusername?: string;
  dbpassword?: string;
  dbssl?: string;
  dbfile?: string;
  template?: string;
  typescript?: boolean;
  javascript?: boolean;
  install?: boolean;
  example?: boolean;
  gitInit?: boolean;
  nonInteractive?: boolean;
  interactive?: boolean;
  templateBranch?: string;
  templatePath?: string;
  adminEmail?: string;
  adminPassword?: string;
  adminFirstname?: string;
}

export interface AdminUser {
  email: string;
  /**
   * As given. `admin:create-user --password-stdin` removes one final line break, and
   * create-strapi-app checks the password without it (see `parseAdminOptions`).
   */
  password: string;
  firstname: string;
}

export type DBClient = 'mysql' | 'postgres' | 'sqlite';

export type DBConfig = {
  client: DBClient;
  connection: {
    host?: string;
    port?: string;
    database?: string;
    username?: string;
    password?: string;
    filename?: string;
    ssl?: boolean;
  };
};

export type PackageManager = 'npm' | 'yarn' | 'pnpm';

export interface Scope {
  name: string;
  rootPath: string;
  template?: string;
  templateBranch?: string;
  templatePath?: string;
  strapiVersion?: string;
  installDependencies?: boolean;
  devDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
  docker?: boolean;
  packageManager: PackageManager;
  runApp?: boolean;
  isQuickstart?: boolean;
  uuid?: string;
  installId?: string;
  database: DatabaseInfo;
  tmpPath?: string;
  packageJsonStrapi?: Record<string, unknown>;
  useTypescript?: boolean;
  useExample?: boolean;
  gitInit?: boolean;
  /** Super admin to create after the install. `null` or missing: the project has no admin. */
  admin?: AdminUser | null;
  /**
   * @deprecated The Growth SSO trial was removed. This field is ignored and kept only so
   * existing callers that still pass it keep compiling.
   */
  shouldCreateGrowthSsoTrial?: boolean;
  /** How the CLI was started: by an agent, in CI, by a person at a terminal, or unknown. */
  invocation: Invocation;
  agentName: string | null;
  /** Resolved at scaffold time when packageManager is pnpm (npm_config_user_agent or pnpm --version). */
  pnpmVersion?: string | null;
}

export type ClientName = 'mysql' | 'postgres' | 'sqlite';

export interface DatabaseInfo {
  client: ClientName;
  connection?: {
    host?: string;
    port?: string;
    database?: string;
    username?: string;
    password?: string;
    filename?: string;
    ssl?: boolean;
  };
}

export interface StderrError extends Error {
  stderr: string;
}

export function isStderrError(error: unknown): error is StderrError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'stderr' in error &&
    typeof error.stderr === 'string'
  );
}

export function isAllOutputError(error: unknown): error is { all: string } {
  return (
    typeof error === 'object' && error !== null && 'all' in error && typeof error.all === 'string'
  );
}
