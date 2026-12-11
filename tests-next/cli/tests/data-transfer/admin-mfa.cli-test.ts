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
});
