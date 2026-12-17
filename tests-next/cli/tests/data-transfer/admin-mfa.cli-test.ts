import path from 'node:path';

import {
  queryDb,
  scaffoldConfig,
  seedApp,
  startServer,
  stopAllServers,
  type App,
  type Database,
  type Server,
} from '@strapi/tests-shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp, port, runStrapi } from '../helpers';
import { exportApp, scaffoldContentTypes, seedContent } from './fixture';

let app: App;
let database: Database;
let userId: number;

/**
 * The two-factor data lives in internal `admin::` models (future flag `unstableAdminMfa`). They are
 * not content types, so no export streams them, and a local restore must leave them in place: the
 * imported archive carries no admin users, so the destination keeps its own users and their
 * factors.
 */
const MFA_MODELS = [
  'admin::mfa-factor',
  'admin::mfa-user-state',
  'admin::mfa-recovery-code',
] as const;

const ADMIN = {
  email: 'admin@test.io',
  password: 'Testing123!',
  firstname: 'Super',
  lastname: 'Admin',
  roles: ['strapi-super-admin'],
};

const strapi = (args: string[]) => runStrapi(app, args, { database });

/** Start the app for one call, to write or read rows through the test plugin. */
const withServer = async <T>(fn: (server: Server) => Promise<T>) => {
  const server = await startServer(app, { port, database });
  try {
    return await fn(server);
  } finally {
    await server.stop();
  }
};

const countRows = () =>
  withServer(async (server) => {
    const counts: Record<string, number> = {};
    for (const uid of [...MFA_MODELS, 'admin::user'] as const) {
      counts[uid] = await queryDb<number>(server, uid, 'count', {});
    }
    return counts;
  });

const expected = Object.fromEntries([...MFA_MODELS, 'admin::user'].map((uid) => [uid, 1]));

/** One row in each model for the seeded user, whatever an earlier test left. */
const resetMfaRows = () =>
  withServer(async (server) => {
    for (const uid of MFA_MODELS) {
      await queryDb(server, uid, 'deleteMany', { where: {} });
    }
    await queryDb(server, 'admin::mfa-user-state', 'create', { data: { userId } });
    await queryDb(server, 'admin::mfa-factor', 'create', {
      data: { userId, type: 'totp', status: 'active', name: 'Authenticator', secret: 'secret' },
    });
    await queryDb(server, 'admin::mfa-recovery-code', 'create', {
      data: { userId, codeHash: 'hash' },
    });
  });

/**
 * `core_store` rows that hold the admin's two-factor policy and, with the flag on, its SSO settings
 * (whose SSO-locked roles exempt users from two-factor authentication). An import neither writes
 * nor clears them: the destination keeps its own. `core_admin_mfa-feature-state` is protected too,
 * but every boot rewrites it, so a test cannot tell the archive's value from the destination's.
 */
const PROTECTED_STORE = {
  archive: {
    'core_admin_security-settings': { mode: 'optional', graceDays: 3 },
    core_admin_auth: {
      providers: { autoRegister: true, defaultRole: null, ssoLockedRoles: [] },
    },
  },
  destination: {
    'core_admin_security-settings': { mode: 'optional', graceDays: 9 },
    core_admin_auth: {
      providers: { autoRegister: false, defaultRole: null, ssoLockedRoles: [] },
    },
  },
};

/** An ordinary row, which a full import still replaces with the archive's. */
const ORDINARY_KEY = 'plugin_tests_transfer-marker';

const setStoreRows = (rows: Record<string, unknown>) =>
  withServer(async (server) => {
    for (const [key, value] of Object.entries(rows)) {
      await queryDb(server, 'strapi::core-store', 'deleteMany', { where: { key } });
      await queryDb(server, 'strapi::core-store', 'create', {
        data: { key, value: JSON.stringify(value), type: 'object' },
      });
    }
  });

const readStoreRows = (keys: string[]) =>
  withServer(async (server) => {
    const rows = await queryDb<Array<{ key: string; value: string }>>(
      server,
      'strapi::core-store',
      'findMany',
      { where: { key: { $in: keys } } }
    );
    return Object.fromEntries(rows.map(({ key, value }) => [key, JSON.parse(value)]));
  });

let archive: string;

describe('import into an app with two-factor data', () => {
  beforeAll(async () => {
    ({ app, database } = await createApp((generated) => {
      scaffoldContentTypes(generated);
      scaffoldConfig(generated, 'features', { future: { unstableAdminMfa: true } });
    }));
    await seedContent(app, database);
    const { adminUsers } = await seedApp(app, { adminUsers: [ADMIN] }, { database });
    userId = adminUsers[0].id;
    await setStoreRows({ ...PROTECTED_STORE.archive, [ORDINARY_KEY]: { from: 'archive' } });

    const result = await strapi(['export', '--no-encrypt', '--no-compress', '-f', 'output']);
    expect(result.code, result.output).toBe(0);
    archive = path.join(app.dir, 'output.tar');
  });

  beforeEach(resetMfaRows);

  afterAll(stopAllServers);

  it('does not export admin data', async () => {
    const { entities, links } = await exportApp(app, database, 'snapshot');

    expect(entities.filter(({ type }) => type.startsWith('admin::'))).toEqual([]);
    expect(
      links.filter(
        ({ left, right }) => left.type.startsWith('admin::') || right.type.startsWith('admin::')
      )
    ).toEqual([]);
  });

  it.each([
    ['a full import', []],
    ['--only content', ['--only', 'content']],
    ['--exclude config', ['--exclude', 'config']],
  ])('keeps the two-factor rows after %s', async (_label, args) => {
    expect(await countRows()).toEqual(expected);

    const result = await strapi(['import', '-f', archive, '--force', ...args]);
    expect(result.code, result.output).toBe(0);
    expect(result.stdout).toMatch(/Import process has been completed successfully/);

    expect(await countRows()).toEqual(expected);
  });

  it.each([
    ['a full import', [], 'archive'],
    ['--only content', ['--only', 'content'], 'destination'],
    ['--exclude config', ['--exclude', 'config'], 'destination'],
  ])(
    'keeps the admin security settings in core_store after %s',
    async (_label, args, ordinaryFrom) => {
      await setStoreRows({
        ...PROTECTED_STORE.destination,
        [ORDINARY_KEY]: { from: 'destination' },
      });

      const result = await strapi(['import', '-f', archive, '--force', ...args]);
      expect(result.code, result.output).toBe(0);

      const keys = [...Object.keys(PROTECTED_STORE.destination), ORDINARY_KEY];
      const rows = await readStoreRows(keys);
      expect(rows['core_admin_security-settings']).toEqual(
        PROTECTED_STORE.destination['core_admin_security-settings']
      );
      expect(rows.core_admin_auth).toMatchObject(PROTECTED_STORE.destination.core_admin_auth);
      expect(rows[ORDINARY_KEY]).toEqual({ from: ordinaryFrom });
    }
  );
});
