import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  databaseFromEnv,
  generateApp,
  resetDatabase,
  runInServer,
  scaffoldComponent,
  scaffoldConfig,
  scaffoldContentType,
  scaffoldServerScript,
  seedApp,
  startServer,
  type App,
  type Server,
} from '@strapi/tests-shared';

import { port, request, SUPER_ADMIN, worker, type TestApp } from '../../../helpers';
import { STOCK_UP_USER_SCHEMA, TEST_PASSWORD, UP_USER_UID, USER_UID } from './constants';
import { scaffoldMigrationDb } from './migration-db';
import {
  replaceScaffoldedConfig,
  scaffoldEndUsers,
  TEST_ENCRYPTION_KEY,
  type EndUsersOptions,
} from './setup-end-users-app';

/**
 * A project that has used the Users & Permissions plugin: users, roles, permissions, stores, admin
 * permissions and tokens, all written by the plugin itself, on the database the end-users plugin
 * then boots on to migrate it.
 *
 * One app per file: `setupUsersPermissionsProject` boots it with Users & Permissions and seeds
 * it; `ctx.server.restart({ beforeStart })` with `scaffoldMigratedProject` (or
 * `scaffoldUsersPermissionsProject` to go back) boots the same app and database again with the
 * other plugin. Nothing has to be put back for the next file.
 */

const MEMO = 'api::memo.memo';
const ORGANIZATION = 'api::organization.organization';

/** The front end the migrated project trusts: Better Auth's own endpoints refuse a request without it */
export const ORIGIN = 'https://app.example.test';
const SEED_SCRIPT = 'users-permissions-project';
const MIGRATION_SERVER_SCRIPT = 'migration-server';

export type FixtureUser =
  'alice' | 'aliceDuplicate' | 'bob' | 'carol' | 'dave' | 'erinUpper' | 'erin' | 'frank';

export interface UsersPermissionsProject {
  users: Record<
    FixtureUser,
    { id: number; documentId: string; email: string; username: string; password: string | null }
  >;
  roles: Record<
    'public' | 'authenticated' | 'editors' | 'editorsLower',
    { id: number; documentId: string }
  >;
  jwtSecret: string;
  githubSecret: string;
  /** Bob's, 40 hex characters */
  confirmationToken: string;
  /** Alice's */
  oldTokens: { legacyJwt: string; refreshToken: string | null };
  adminEditor: { email: string; password: string };
  ids: { memo: number; organization: number; file: number };
  /** The shape of the project: what the end-users boot of the same app needs to know */
  options: { refresh: boolean; friends: boolean };
}

/** What a project adds to the profile: what the migration carries over from the user */
export const MIGRATED_PROFILE_ATTRIBUTES: Record<string, unknown> = {
  company: { type: 'string' },
  tags: { type: 'json' },
  seo: { type: 'component', repeatable: false, component: 'shared.seo' },
  avatar: { type: 'media', multiple: false, allowedTypes: ['images', 'files'] },
  organization: { type: 'relation', relation: 'manyToOne', target: ORGANIZATION },
};

/**
 * A token the way Users & Permissions signed one in its default mode: `{ id }` with the numeric
 * id, HS256, one hour.
 */
export const signLegacyJwt = (
  secret: string,
  { id }: { id: number | string },
  options: { expiresIn?: string | number; algorithm?: jwt.Algorithm } = {}
) =>
  jwt.sign({ id }, secret, {
    algorithm: options.algorithm ?? 'HS256',
    expiresIn: options.expiresIn ?? '1h',
  } as jwt.SignOptions);

/* -------------------------------------------------------------------------------------------------
 * The app's files
 * -----------------------------------------------------------------------------------------------*/

const upExtensionDir = (app: App) => path.join(app.dir, 'src', 'extensions', 'users-permissions');

/** The memo type: its `author` points at the given user type, one way when it is the end user's */
const scaffoldMemo = (app: App, target: string) =>
  scaffoldContentType(app, {
    singularName: 'memo',
    displayName: 'Memo',
    attributes: {
      title: { type: 'string' },
      author:
        target === UP_USER_UID
          ? { type: 'relation', relation: 'manyToOne', target, inversedBy: 'memos' }
          : { type: 'relation', relation: 'manyToOne', target },
    },
  });

const scaffoldProjectTypes = (app: App) => {
  scaffoldComponent(app, {
    uid: 'shared.seo',
    displayName: 'seo',
    attributes: { metaTitle: { type: 'string' }, metaDescription: { type: 'text' } },
  });
  scaffoldContentType(app, {
    singularName: 'organization',
    displayName: 'Organization',
    attributes: { name: { type: 'string' } },
  });
};

/** The stock user plus what a project adds: the profile's five, `favorites` and `memos` */
const scaffoldUsersPermissionsExtension = (app: App, { friends }: { friends: boolean }) => {
  const file = path.join(upExtensionDir(app), 'content-types', 'user', 'schema.json');

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `${JSON.stringify(
      {
        ...STOCK_UP_USER_SCHEMA,
        attributes: {
          ...STOCK_UP_USER_SCHEMA.attributes,
          ...MIGRATED_PROFILE_ATTRIBUTES,
          favorites: { type: 'relation', relation: 'manyToMany', target: ORGANIZATION },
          ...(friends
            ? { friends: { type: 'relation', relation: 'manyToMany', target: UP_USER_UID } }
            : {}),
          memos: { type: 'relation', relation: 'oneToMany', target: MEMO, mappedBy: 'author' },
        },
      },
      null,
      2
    )}\n`
  );
};

const hasEndUsersDependency = (app: App) =>
  '@strapi/plugin-end-users' in
  (JSON.parse(fs.readFileSync(path.join(app.dir, 'package.json'), 'utf8')).dependencies ?? {});

/**
 * The app as Users & Permissions serves it: the project's types, the memo pointing at the Users &
 * Permissions user, the user extension, and only that plugin on.
 */
export const scaffoldUsersPermissionsProject = (
  app: App,
  { jwtSecret, refresh, friends }: { jwtSecret: string; refresh: boolean; friends: boolean }
) => {
  fs.rmSync(path.join(app.dir, 'src', 'extensions', 'end-users'), {
    recursive: true,
    force: true,
  });
  scaffoldProjectTypes(app);
  scaffoldMemo(app, UP_USER_UID);
  scaffoldUsersPermissionsExtension(app, { friends });
  replaceScaffoldedConfig(app, 'plugins', {
    'users-permissions': {
      enabled: true,
      config: {
        jwtSecret,
        // Without it the plugin signs the one-token way
        ...(refresh ? { jwtManagement: 'refresh', sessions: { httpOnly: false } } : {}),
      },
    },
    // An app that has booted end-users has it as a dependency: Strapi would load it
    ...(hasEndUsersDependency(app) ? { 'end-users': { enabled: false } } : {}),
  });
  scaffoldConfig(app, 'admin', { secrets: { encryptionKey: TEST_ENCRYPTION_KEY } });
  scaffoldServerScript(app, path.join(__dirname, 'server', `${SEED_SCRIPT}.js`));
  // What the migration files read in the server: the database, the store, the plugin's services
  scaffoldServerScript(app, path.join(__dirname, 'server', `${MIGRATION_SERVER_SCRIPT}.js`));
  scaffoldMigrationDb(app);
};

export interface MigratedProjectOptions {
  /** Merged over `{ fromUsersPermissions: true, registrationFields: ['company', 'nickname'] }` */
  migration?: Record<string, unknown>;
  /** Merged over the compatibility config the project needs, then `migration` over it */
  pluginConfig?: EndUsersOptions['pluginConfig'];
}

/**
 * The end-users plugin on the project's database, Users & Permissions off, with the compatibility
 * mode on and the project's secret and tokens. The Users & Permissions extension gives way to the
 * profile's, and the memo points at the end user. Call it in the `beforeStart` of a restart.
 */
export const scaffoldMigratedProject = (
  app: App,
  project: UsersPermissionsProject,
  { migration, pluginConfig }: MigratedProjectOptions = {}
) => {
  fs.rmSync(upExtensionDir(app), { recursive: true, force: true });
  scaffoldMemo(app, USER_UID);
  replaceScaffoldedConfig(app, 'plugins', {});
  scaffoldEndUsers(app, {
    profileAttributes: {
      ...MIGRATED_PROFILE_ATTRIBUTES,
      ...(project.options.friends
        ? { friends: { type: 'relation', relation: 'manyToMany', target: USER_UID } }
        : {}),
    },
    pluginConfig: {
      compat: {
        usersPermissions: true,
        // No date: the old tokens are accepted for 30 days after the cutover the migration records,
        // as in a project the file migration rewrote
        legacyJwt: { secret: project.jwtSecret },
        refresh: { enabled: project.options.refresh },
      },
      trustedOrigins: [ORIGIN],
      ...pluginConfig,
      migration: {
        fromUsersPermissions: true,
        registrationFields: ['company', 'nickname'],
        ...migration,
      },
    },
  });
};

export interface UsersPermissionsProjectApp extends TestApp {
  project: UsersPermissionsProject;
}

/**
 * Generate the file's app, boot it with Users & Permissions on an empty database and seed a project
 * through the plugin itself. `SUPER_ADMIN` is seeded too. The server keeps running: restart it
 * with `scaffoldMigratedProject` to boot end-users on the same database.
 */
export const setupUsersPermissionsProject = async ({
  name,
  refresh = false,
  friends = false,
  serverTimeout,
}: {
  name: string;
  /** Users & Permissions' refresh mode, and alice's refresh token */
  refresh?: boolean;
  /** A relation from the user to the user, which adds a link table to the project and its profile */
  friends?: boolean;
  /** How long a start of the server may take, in ms (the shared default is 120 s), for a project that is large */
  serverTimeout?: number;
}): Promise<UsersPermissionsProjectApp> => {
  const database = databaseFromEnv();
  const jwtSecret = randomBytes(32).toString('hex');
  const app = await generateApp({ name: `api-${name}-${worker}` });

  await resetDatabase(app, database);
  scaffoldUsersPermissionsProject(app, { jwtSecret, refresh, friends });

  const seeded = await seedApp(app, { adminUsers: [SUPER_ADMIN] }, { database });
  const server = await startServer(app, { port, database, timeout: serverTimeout });
  const project = await seedProject(server, { jwtSecret, refresh, friends });

  return { app, server, database, seeded, project };
};

/** Seed the project through the plugin, in a server where Users & Permissions is on */
const seedProject = async (
  server: Server,
  { jwtSecret, refresh, friends }: { jwtSecret: string; refresh: boolean; friends: boolean }
): Promise<UsersPermissionsProject> => {
  const seed = await runInServer<
    Omit<UsersPermissionsProject, 'jwtSecret' | 'oldTokens' | 'options'>
  >(server, SEED_SCRIPT, 'seed', { password: TEST_PASSWORD, origin: ORIGIN });

  // Alice's tokens: the one-token kind, and the refresh token the plugin itself hands out
  const legacyJwt = signLegacyJwt(jwtSecret, { id: seed.users.alice.id });
  let refreshToken: string | null = null;

  if (refresh) {
    const res = await request(server, '/api/auth/local', {
      method: 'POST',
      body: { identifier: seed.users.alice.username, password: TEST_PASSWORD },
    });

    if (res.status !== 200 || typeof res.body.refreshToken !== 'string') {
      throw new Error(`seed: the plugin gave alice no refresh token (${res.status})`);
    }

    refreshToken = res.body.refreshToken;
  }

  return {
    ...seed,
    jwtSecret,
    oldTokens: { legacyJwt, refreshToken },
    options: { refresh, friends },
  };
};

/**
 * Seed the project again on the same app, for a test that needs a project nothing has touched
 * and has changed this one: the database is emptied, the app goes back to Users & Permissions,
 * and the seed runs anew. Cheaper than generating another app. `ctx.project` is replaced.
 */
export const reseedUsersPermissionsProject = async (
  ctx: UsersPermissionsProjectApp
): Promise<UsersPermissionsProject> => {
  const { options } = ctx.project;
  const jwtSecretAgain = randomBytes(32).toString('hex');

  await ctx.server.restart({
    async beforeStart() {
      await resetDatabase(ctx.app, ctx.database);
      scaffoldUsersPermissionsProject(ctx.app, { jwtSecret: jwtSecretAgain, ...options });
      await seedApp(ctx.app, { adminUsers: [SUPER_ADMIN] }, { database: ctx.database });
    },
  });

  // The secret is new with the project: tokens of the old one belong to a project that is gone
  ctx.project = await seedProject(ctx.server, { jwtSecret: jwtSecretAgain, ...options });

  return ctx.project;
};
