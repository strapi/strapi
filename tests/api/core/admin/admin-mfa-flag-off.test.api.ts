'use strict';

import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest, createRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

jest.setTimeout(120_000);

/**
 * The default product state: `unstableAdminMfa` off, as it is for every API suite that does not
 * switch it on. This proves the real route table, login path, user endpoints and permission
 * registry behave as they did on develop for an install that never opted in.
 *
 * The flag is pinned off explicitly, so a shell that exports UNSTABLE_ADMIN_MFA cannot turn this
 * suite into a flag-on one. The flag is read from the environment when the app
 * config loads, so it is set before this suite's instance boots and restored afterwards, since
 * `test:api` runs every suite in one process.
 */
describe('Admin MFA with the feature off', () => {
  let strapi: any;
  let rq: any;
  let utils: any;
  let role: any;
  let user: any;
  const password = 'Password123';
  const previousFlag = process.env.UNSTABLE_ADMIN_MFA;

  beforeAll(async () => {
    process.env.UNSTABLE_ADMIN_MFA = 'false';

    strapi = await createStrapiInstance({
      async bootstrap({ strapi: s }: { strapi: any }) {
        s.config.set('admin.rateLimit.enabled', false);
      },
    });
    rq = await createAuthRequest({ strapi });
    utils = createUtils(strapi);

    role = await utils.createRole({ name: 'mfa_flag_off_editor', description: 'test' });
    // An account with a factor from a flag-on boot signs in with its password alone once the
    // flag is off: `admin-mfa-flag-toggle` covers that across boots
    user = await utils.createUser({
      email: 'mfa-flag-off@strapi.io',
      firstname: 'Flag',
      lastname: 'Off',
      password,
      roles: [role.id],
    });
  });

  afterAll(async () => {
    await utils.deleteUsersById([user.id]);
    await utils.deleteRolesById([role.id]);
    await strapi.destroy();

    if (previousFlag === undefined) {
      delete process.env.UNSTABLE_ADMIN_MFA;
    } else {
      process.env.UNSTABLE_ADMIN_MFA = previousFlag;
    }
  });

  test('the flag really is off for this instance', () => {
    expect(strapi.features.future.isEnabled('unstableAdminMfa')).toBe(false);
  });

  test('an account signs in with its password alone, and gets a session', async () => {
    const res = await createRequest({ strapi }).post('/admin/login', {
      body: { email: user.email, password },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.token).toEqual(expect.any(String));
    expect(res.body.data).not.toHaveProperty('mfaRequired');
  });

  /**
   * The routes are not registered, so each path answers what a path that never existed answers:
   * 404 for a GET, and 405 for a POST, because the admin panel's catch-all `GET /admin/*` matches
   * the path. Comparing with such a path keeps this independent of that detail.
   */
  test.each([
    ['GET', '/admin/mfa/me'],
    ['POST', '/admin/mfa/enrol'],
    ['GET', '/admin/mfa/notices'],
    ['GET', '/admin/mfa/events'],
    ['GET', '/admin/mfa/passkeys'],
    ['GET', '/admin/security-settings'],
    ['GET', '/admin/security-settings/mfa-impact?mode=required'],
  ])(
    '%s %s answers as an unknown route, so a disabled install does not advertise it',
    async (method, url) => {
      const res = await rq({ method, url, body: {} });
      const unknown = await rq({ method, url: '/admin/never-a-route', body: {} });

      expect([404, 405]).toContain(res.statusCode);
      expect(res.statusCode).toBe(unknown.statusCode);
    }
  );

  test('POST /admin/login/mfa answers as an unknown route, before reading the body', async () => {
    const body = { challengeToken: 'x'.repeat(64), code: '123456' };
    const res = await createRequest({ strapi }).post('/admin/login/mfa', { body });
    const unknown = await createRequest({ strapi }).post('/admin/never-a-route', { body });

    expect([404, 405]).toContain(res.statusCode);
    expect(res.statusCode).toBe(unknown.statusCode);
  });

  test('the user endpoints carry no enforcement state', async () => {
    const one = await rq({ method: 'GET', url: `/admin/users/${user.id}` });
    // Searched for, not read off the first page: other suites' users share the database and can
    // push this one off it
    const list = await rq({
      method: 'GET',
      url: `/admin/users?_q=${encodeURIComponent(user.email)}`,
    });

    expect(one.statusCode).toBe(200);
    for (const field of [
      'mfaEnabledAt',
      'mfaGraceUntil',
      'mfaLockedAt',
      'mfaRequired',
      'mfaSecret',
    ]) {
      expect(one.body.data).not.toHaveProperty(field);
    }
    expect(list.statusCode).toBe(200);
    const row = list.body.data.results.find((result: any) => result.id === user.id);
    expect(row).toBeDefined();
    for (const field of [
      'mfaEnabledAt',
      'mfaGraceUntil',
      'mfaLockedAt',
      'mfaRequired',
      'mfaSecret',
    ]) {
      expect(row).not.toHaveProperty(field);
    }
  });

  test('the role editor offers no security-settings permission', async () => {
    const res = await rq({ method: 'GET', url: '/admin/permissions' });

    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.body.data)).not.toContain('security-settings');
  });

  /**
   * Gating at registration time: with the flag off the feature registers nothing, rather than
   * registering everything and answering 404. The 404 tests above hold either way; these do not.
   */
  describe('nothing of the feature is registered', () => {
    const registeredPaths = () =>
      strapi.server.listRoutes().map((layer: { path: string }) => layer.path) as string[];

    test('the server has no two-factor or security-settings route', () => {
      const paths = registeredPaths();

      expect(paths).toContain('/admin/login');
      expect(
        paths.filter((path) => /^\/admin\/(mfa|security-settings|login\/mfa)(\/|$)/.test(path))
      ).toEqual([]);
    });

    test('POST /admin/reset-password is registered exactly as on develop, without a limiter', () => {
      expect(registeredPaths()).toContain('/admin/reset-password');

      const resetRoutes = Object.values(strapi.admin.routes as Record<string, { routes: any[] }>)
        .flatMap((router) => router.routes)
        .filter((route) => route.path === '/reset-password');

      expect(resetRoutes).toHaveLength(1);
      expect(resetRoutes[0].config.middlewares).toBeUndefined();
    });

    test('no two-factor model is registered, and the user and role tables carry no column of it', async () => {
      expect(
        strapi
          .get('models')
          .get()
          .filter((model: { uid: string }) => model.uid.startsWith('admin::mfa-'))
      ).toEqual([]);
      expect(strapi.db.metadata.has('admin::mfa-factor')).toBe(false);

      const { schemaInspector } = strapi.db.dialect;
      for (const table of ['admin_users', 'admin_roles']) {
        // eslint-disable-next-line no-await-in-loop
        const columns = (await schemaInspector.getColumns(table)).map(
          (column: { name: string }) => column.name
        );
        expect(columns.filter((name: string) => name.startsWith('mfa_'))).toEqual([]);
      }
    });

    test('a two-factor table exists only where a boot with the flag on persisted it', async () => {
      // The suites share one database, so a flag-on suite may have created the tables, and
      // `persistTablesWithPrefix` keeps them through this boot. Nothing else creates one.
      const tables = (await strapi.db.dialect.schemaInspector.getTables()) as string[];
      const persisted = (
        ((await strapi.store.get({ type: 'core', key: 'persisted_tables' })) ?? []) as Array<
          string | { name: string }
        >
      ).map((table) => (typeof table === 'string' ? table : table.name));

      for (const table of tables.filter((name) => name.startsWith('strapi_admin_mfa_'))) {
        expect(persisted).toContain(table);
      }
    });

    test('the two-factor policy, middleware and actions are not registered', () => {
      expect(Object.keys(strapi.get('policies').getAll('admin::'))).not.toContain(
        'admin::isMfaEnabled'
      );
      expect(Object.keys(strapi.get('middlewares').getAll('admin::'))).not.toContain(
        'admin::mfa-rate-limit'
      );

      const { actionProvider } = strapi.service('admin::permission');
      expect(actionProvider.has('admin::security-settings.read')).toBe(false);
      expect(actionProvider.has('admin::security-settings.update')).toBe(false);
    });

    test('an install that never turned the flag on gets no feature-state write', async () => {
      // The suites share one database and run in any order, so a flag-on suite may have left a
      // marker: whatever it said, this boot leaves no `enabled: true` behind
      const store = strapi.store({ type: 'core', name: 'admin' });
      expect(await store.get({ key: 'mfa-feature-state' })).not.toEqual({ enabled: true });

      // From the state of an install that never had the flag on, the boot work writes nothing
      await store.delete({ key: 'mfa-feature-state' });
      await strapi.service('admin::mfa').bootstrap();

      expect(
        await strapi.db
          .query('strapi::core-store')
          .count({ where: { key: 'core_admin_mfa-feature-state' } })
      ).toBe(0);
    });
  });
});
