import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  createRequest,
  createSuperAdminRequest,
  role,
  runMfaAction,
  setupMfaApp,
  user as seededUser,
  type LegacyRequest,
} from './utils/mfa';

interface FeatureRegistration {
  flagEnabled: boolean;
  routePaths: string[];
  resetRouteMiddlewares: unknown[];
  mfaModels: string[];
  hasFactorMetadata: boolean;
  tables: string[];
  persistedTables: string[];
  policies: string[];
  middlewares: string[];
  securitySettingsActions: { read: boolean; update: boolean };
}

/**
 * The default product state: `unstableAdminMfa` off, as it is for every API suite that does not
 * switch it on. This proves the real route table, login path, user endpoints and permission
 * registry behave as they did on develop for an install that never opted in.
 *
 * The flag is pinned off in the app's config rather than left to the default, so the file keeps
 * testing the off state if the default changes. What the boot registered is read in the server
 * (`server/admin-mfa.js`).
 */
describe('Admin MFA with the feature off', () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  let rq: LegacyRequest;
  let user: { id: number; email: string };
  let registration: FeatureRegistration;
  const password = 'Password123';

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-flag-off',
      mfa: false,
      seed: {
        adminRoles: [role('mfa-flag-off-editor')],
        // An account with a factor from a flag-on boot signs in with its password alone once the
        // flag is off: `admin-mfa-flag-toggle` covers that across boots
        adminUsers: [seededUser('mfa-flag-off@strapi.io', password, ['mfa-flag-off-editor'])],
      },
    });
    rq = await createSuperAdminRequest(ctx.server);
    [, user] = ctx.seeded.adminUsers;
    registration = await runMfaAction<FeatureRegistration>(ctx.server, 'featureRegistration');
  });

  afterAll(stopAllServers);

  test('the flag really is off for this instance', () => {
    expect(registration.flagEnabled).toBe(false);
  });

  test('an account signs in with its password alone, and gets a session', async () => {
    const res = await http().post('/admin/login', {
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
    ['POST', '/admin/mfa/reauth'],
    ['POST', '/admin/mfa/reauth/options'],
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
    const res = await http().post('/admin/login/mfa', { body });
    const unknown = await http().post('/admin/never-a-route', { body });

    expect([404, 405]).toContain(res.statusCode);
    expect(res.statusCode).toBe(unknown.statusCode);
  });

  test('the user endpoints carry no enforcement state', async () => {
    const one = await rq({ method: 'GET', url: `/admin/users/${user.id}` });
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
    test('the server has no two-factor or security-settings route', () => {
      const paths = registration.routePaths;

      expect(paths).toContain('/admin/login');
      expect(
        paths.filter((path) => /^\/admin\/(mfa|security-settings|login\/mfa)(\/|$)/.test(path))
      ).toEqual([]);
    });

    test('POST /admin/reset-password is registered exactly as on develop, without a limiter', () => {
      expect(registration.routePaths).toContain('/admin/reset-password');

      // One route, with no middleware (null: none configured)
      expect(registration.resetRouteMiddlewares).toEqual([null]);
    });

    test('no two-factor model is registered, and the user and role tables carry no column of it', async () => {
      expect(registration.mfaModels).toEqual([]);
      expect(registration.hasFactorMetadata).toBe(false);

      for (const table of ['admin_users', 'admin_roles']) {
        const columns = await runMfaAction<string[]>(ctx.server, 'columns', { table });
        expect(columns).toContain('id');
        expect(columns.filter((name) => name.startsWith('mfa_'))).toEqual([]);
      }
    });

    test('a two-factor table exists only where a boot with the flag on persisted it', () => {
      // `persistTablesWithPrefix` keeps the tables a flag-on boot created through a flag-off one
      // (`admin-mfa-flag-toggle` boots both ways over one database). This app never booted with
      // the flag on, so it has none, and any it had would have to be persisted ones.
      const mfaTables = registration.tables.filter((name) => name.startsWith('strapi_admin_mfa_'));

      expect(mfaTables).toEqual([]);
      for (const table of mfaTables) {
        expect(registration.persistedTables).toContain(table);
      }
    });

    test('the two-factor policy, middleware and actions are not registered', () => {
      expect(registration.policies).toContain('admin::isAuthenticatedAdmin');
      expect(registration.policies).not.toContain('admin::isMfaEnabled');
      expect(registration.middlewares).not.toContain('admin::mfa-rate-limit');
      expect(registration.securitySettingsActions).toEqual({ read: false, update: false });
    });

    test('an install that never turned the flag on gets no feature-state write', async () => {
      const { afterBoot, rowsAfterBootstrap } = await runMfaAction<{
        afterBoot: unknown;
        rowsAfterBootstrap: number;
      }>(ctx.server, 'featureStateWrite');

      // Whatever an earlier boot left, this boot leaves no `enabled: true` behind
      expect(afterBoot).not.toEqual({ enabled: true });
      // From the state of an install that never had the flag on, the boot work writes nothing
      expect(rowsAfterBootstrap).toBe(0);
    });
  });
});
