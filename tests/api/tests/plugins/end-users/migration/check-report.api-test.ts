/**
 * Check mode: end-users dormant next to a running users-permissions, with only the admin routes
 * that report on the project and plan its files. The case over end-users data is in
 * `check-data.api-test.ts`, so the two apps start on parallel workers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  createContentAPIClient,
  SUPER_ADMIN,
  type Client,
} from '../../../helpers';
import { TEST_PASSWORD } from '../utils/constants';
import {
  checkMode,
  contentTypeUids,
  dbOf,
  restoreEnvironment,
  setEnvironment,
} from '../utils/migration-app';
import {
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

const MIGRATION = '/end-users/migration';
const REPORT_KEY = 'plugin_end-users_migration-report';

describe('migration from users-permissions: check mode', () => {
  let ctx: UsersPermissionsProjectApp;
  let rqAdmin: Client;

  /** Every table with its row count: the database's whole state, for before and after */
  const databaseState = async () => {
    const db = dbOf(ctx);
    const names = await db.tables();
    const counts: Record<string, number> = {};

    for (const name of names.filter((table) => table.startsWith('up_'))) {
      counts[name] = await db.count(name);
    }

    return { names, counts };
  };

  beforeAll(async () => {
    ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-check' });
    await checkMode(ctx);
    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  it('starts next to users-permissions without an end-users table or Content API route', async () => {
    const { names } = await databaseState();

    expect(names.filter((name) => name.startsWith('eu_'))).toEqual([]);

    const rq = createContentAPIClient(ctx.server);
    const login = await rq.post('/auth/local', {
      body: { identifier: 'Alice', password: TEST_PASSWORD },
    });

    expect(login.status).toBe(200);
    expect((await rq.get('/end-users/permissions/me')).status).toBe(404);
    expect(await contentTypeUids(ctx.server, 'plugin::end-users')).toEqual([]);
  });

  it('reports the seeded project without changing the database', async () => {
    const before = await databaseState();
    const res = await rqAdmin.post(`${MIGRATION}/check`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      mode: 'check',
      report: {
        source: 'check',
        counts: { users: Object.keys(ctx.project.users).length, providerUsers: { github: 1 } },
      },
    });

    const after = await databaseState();

    expect(after).toEqual(before);
  });

  it('lists the duplicate address, the providers, the untranslated template and the api token', async () => {
    const res = await rqAdmin.get(MIGRATION);
    const kinds = new Set<string>(
      res.body.data.report.items.map((item: { kind: string }) => item.kind)
    );

    expect(res.status).toBe(200);
    expect(res.body.data.mode).toBe('check');
    expect(res.body.data.legacyJwtHits).toBeNull();

    for (const kind of [
      'duplicate-email',
      'provider-needs-input',
      'template-untranslated',
      'api-token',
    ]) {
      expect(kinds).toContain(kind);
    }
  });

  it('leaves the GraphQL schema as it is, and says what the switch will change in it', async () => {
    // Users & Permissions' user: `email` is required, so its output field is non-null. The full
    // register would make it nullable, with every other required output field
    const res = await createClient(ctx.server).post('/graphql', {
      body: {
        query: '{ __type(name: "UsersPermissionsUser") { fields { name type { kind } } } }',
      },
    });

    expect(res.status).toBe(200);

    const fields = res.body.data.__type.fields as Array<{ name: string; type: { kind: string } }>;

    expect(fields.find((field) => field.name === 'email')?.type.kind).toBe('NON_NULL');

    const { report } = (await rqAdmin.get(MIGRATION)).body.data;
    const announced = report.items.find(
      (item: { id: string }) => item.id === 'graphql-nullable:required'
    );

    expect(announced).toMatchObject({ kind: 'graphql-nullable', severity: 'info' });
    expect(announced.message).toContain('on every content type and component');
  });

  it('stores a report with no seeded address, username or provider secret', async () => {
    const row = await dbOf(ctx).first({
      table: 'strapi_core_store_settings',
      where: { key: REPORT_KEY },
    });
    const stored = String(row?.value);
    const { project } = ctx;
    const secrets = [project.githubSecret, project.jwtSecret, project.confirmationToken];
    const addresses = Object.values(project.users).map((user) => user.email);

    expect(JSON.parse(stored).source).toBe('check');

    for (const text of [...secrets, ...addresses, 'alice.second', 'frank@home']) {
      expect(stored).not.toContain(text);
    }
  });

  it('lists the files the switch needs and refuses to write them outside development', async () => {
    // The server runs in development with autoReload on, as `strapi develop` does: the plan
    // reads both, so the test turns the reload off, which is what "outside development" means to it
    const previous = await setEnvironment(ctx.server, { autoReload: false });

    try {
      const res = await rqAdmin.get(`${MIGRATION}/files`);

      expect(res.status).toBe(200);

      const { data } = res.body;
      const paths = data.changes.map((change: { path: string }) => change.path);

      expect(paths).toContain('src/extensions/end-users/content-types/profile/schema.json');
      expect(paths).toContain('src/api/memo/content-types/memo/schema.json');
      expect(data.configBlock).toContain('fromUsersPermissions: true');
      expect(data).not.toHaveProperty('configChange');
      expect(data.writable).toBe(false);
      expect(data.reason).toBe('not-development');

      const sent = JSON.stringify(data);

      for (const secret of [ctx.project.githubSecret, ctx.project.jwtSecret]) {
        expect(sent).not.toContain(secret);
      }

      expect((await rqAdmin.post(`${MIGRATION}/files`)).status).toBe(403);
    } finally {
      await restoreEnvironment(ctx.server, previous);
    }
  });

  it('answers 409 with the reason when the plan cannot be written', async () => {
    // The test app's config/plugins file is not one a plan can edit
    const previous = await setEnvironment(ctx.server, { nodeEnv: 'development', autoReload: true });

    try {
      const res = await rqAdmin.post(`${MIGRATION}/files`);

      expect(res.status).toBe(409);
      expect(res.body.error.details).toEqual({ reason: 'config-not-editable' });
    } finally {
      await restoreEnvironment(ctx.server, previous);
    }
  });
});
