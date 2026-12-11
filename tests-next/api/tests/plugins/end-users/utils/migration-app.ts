import fs from 'node:fs';
import path from 'node:path';
import {
  runInServer,
  scaffoldDependency,
  scaffoldPlugin,
  scaffoldServerScript,
  type Server,
} from '@strapi/tests-shared';

import { scaffoldEndUsers } from './setup-end-users-app';
import { migrationDb, type MigrationDb, type MigrationDbTarget } from './migration-db';
import {
  scaffoldMigratedProject,
  scaffoldUsersPermissionsProject,
  type MigratedProjectOptions,
  type UsersPermissionsProjectApp,
} from './users-permissions-project';

/**
 * The boots of a migration file: the same app and database started again with the Users &
 * Permissions plugin, with end-users migrating, or with both (check mode). A file that boots many
 * times restarts one app, and rewrites the app's files in the `beforeStart` of each restart.
 */

const FAIL_SCRIPT = 'migration-fail-statements';
const FAIL_FILE = 'fail-statements.json';

export interface BootOptions {
  /** Server scripts (paths) copied into the app before this boot, next to the plugin's own */
  scripts?: string[];
  /** Runs while the server is down, before the app's files are written */
  beforeStart?: () => void | Promise<void>;
  /** Make the SQL statements that match fail, for a start that has to stop part way */
  failStatements?: RegExp;
  /** The GraphQL plugin, which the old suite's app always had. Default: on */
  graphql?: boolean;
}

export interface MigrateOptions extends BootOptions, MigratedProjectOptions {}

const prepare = async (ctx: UsersPermissionsProjectApp, options: BootOptions) => {
  await options.beforeStart?.();

  if (options.graphql !== false) {
    scaffoldDependency(ctx.app, '@strapi/plugin-graphql');
  }

  for (const script of options.scripts ?? []) {
    scaffoldServerScript(ctx.app, script);
  }

  const control = path.join(ctx.app.dir, FAIL_FILE);

  if (options.failStatements) {
    scaffoldServerScript(ctx.app, path.join(__dirname, 'server', `${FAIL_SCRIPT}.js`));
    fs.writeFileSync(
      control,
      JSON.stringify({ source: options.failStatements.source, flags: options.failStatements.flags })
    );
  } else {
    fs.rmSync(control, { force: true });
  }
};

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * What a start that failed printed, for the test to read the reason from: only what this start
 * printed, not the failed starts before it. Strapi prints an error in a box, in colors, and breaks
 * its lines there: the colors and the box are taken off and the lines joined again.
 */
const failedStart = async (server: Server, boot: () => Promise<void>): Promise<string> => {
  const mark = server.logMark();

  try {
    await boot();
  } catch {
    return server
      .logs(mark)
      .replace(ANSI, '')
      .replace(/[┌└]─+[┐┘]/g, '')
      .replace(/\s*│[\s│]*/g, ' ');
  }

  throw new Error('The start was expected to fail and it succeeded');
};

/** The same app and database, started with end-users and Users & Permissions off */
export const migrate = (ctx: UsersPermissionsProjectApp, options: MigrateOptions = {}) => {
  const { migration, pluginConfig, ...boot } = options;

  return ctx.server.restart({
    async beforeStart() {
      await prepare(ctx, boot);
      scaffoldMigratedProject(ctx.app, ctx.project, { migration, pluginConfig });
    },
  });
};

/** Like `migrate`, for a start that has to fail: resolves with what the server printed */
export const migrateFails = (ctx: UsersPermissionsProjectApp, options: MigrateOptions = {}) =>
  failedStart(ctx.server, () => migrate(ctx, options));

/** The app as Users & Permissions serves it again (after a rollback), end-users off */
export const usersPermissionsAgain = (ctx: UsersPermissionsProjectApp, options: BootOptions = {}) =>
  ctx.server.restart({
    async beforeStart() {
      await prepare(ctx, options);
      scaffoldUsersPermissionsProject(ctx.app, {
        jwtSecret: ctx.project.jwtSecret,
        ...ctx.project.options,
      });
    },
  });

/**
 * Users & Permissions and end-users both on, the migration in check mode (or `false`): the
 * plugin is dormant next to a running Users & Permissions.
 */
export const checkMode = (
  ctx: UsersPermissionsProjectApp,
  migration: 'check' | false = 'check',
  options: BootOptions = {}
) =>
  ctx.server.restart({
    async beforeStart() {
      await prepare(ctx, options);

      const { jwtSecret, options: shape } = ctx.project;

      scaffoldUsersPermissionsProject(ctx.app, { jwtSecret, ...shape });
      scaffoldEndUsers(ctx.app, {
        pluginConfig: { migration: { fromUsersPermissions: migration } },
      });
      // The end-users scaffold turns Users & Permissions off: put it back as the project has it
      scaffoldPlugin(ctx.app, 'users-permissions', {
        config: {
          jwtSecret,
          ...(shape.refresh ? { jwtManagement: 'refresh', sessions: { httpOnly: false } } : {}),
        },
      });
    },
  });

export const checkModeFails = (
  ctx: UsersPermissionsProjectApp,
  migration: 'check' | false = 'check',
  options: BootOptions = {}
) => failedStart(ctx.server, () => checkMode(ctx, migration, options));

export const dbOf = (ctx: MigrationDbTarget): MigrationDb =>
  migrationDb({ app: ctx.app, server: ctx.server, database: ctx.database });

const SERVER_SCRIPT = 'migration-server';

/** The plugin's store (`end-users` by default) */
export const storeGet = <T = unknown>(
  server: Server,
  key: string,
  scope: { type?: string; name?: string } = {}
) => runInServer<T>(server, SERVER_SCRIPT, 'storeGet', { key, ...scope });

export const storeSet = (server: Server, key: string, value: unknown) =>
  runInServer(server, SERVER_SCRIPT, 'storeSet', { key, value });

/** `strapi.plugin(plugin).service(service)[method](...args)`, or `strapi.service(service)` */
export const callService = <T = unknown>(
  server: Server,
  target: { plugin?: string; service: string },
  method: string,
  ...args: unknown[]
) => runInServer<T>(server, SERVER_SCRIPT, 'callService', { ...target, method, args });

/** The uids of the content types the app has registered that start with `prefix` */
export const contentTypeUids = (server: Server, prefix: string) =>
  runInServer<string[]>(server, SERVER_SCRIPT, 'contentTypeUids', { prefix });

/** Change `NODE_ENV` and the `autoReload` setting, which the file plan reads, until `restoreEnvironment` */
export const setEnvironment = (
  server: Server,
  environment: { nodeEnv?: string; autoReload?: boolean }
) =>
  runInServer<{ nodeEnv: string | null; autoReload: boolean }>(
    server,
    SERVER_SCRIPT,
    'setEnvironment',
    environment
  );

export const restoreEnvironment = (
  server: Server,
  previous: { nodeEnv: string | null; autoReload: boolean }
) => runInServer(server, SERVER_SCRIPT, 'restoreEnvironment', previous);

export interface MigrationRecord {
  status: string;
  cutoverAt: string | null;
  completedAt?: string | null;
  completedSteps: string[];
  staged: Record<string, string>;
  attempt: number;
  claim: unknown;
  carried: { defaultRoleDocumentId: string | null; copied: string[]; columns: string[] };
  [key: string]: unknown;
}

/** The migration record, as the plugin's store holds it */
export const migrationRecord = (server: Server) => storeGet<MigrationRecord>(server, 'migration');

export interface ReportItem {
  id: string;
  kind: string;
  severity: string;
  message?: string;
  refs?: string[];
  count?: number;
}

export const migrationReport = (server: Server) =>
  storeGet<{ items: ReportItem[] }>(server, 'migration-report');
