import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldConfig, seed, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../helpers';

const PASSWORD = 'Password123';
const SUPER_ADMIN_PASSWORD = SUPER_ADMIN.password;
const REFRESH_COOKIE = 'strapi_admin_refresh';
const MISSING_PASSWORD = {
  currentPassword: ["Your current password is required to change a user's email or password"],
};
const USER_MANAGER_ROLE = 'credential-change-user-manager';

/**
 * PUT /admin/users/:id applies the profile's credential rules when it changes a user's email or
 * password. Each control is tested on its own. The rules do not depend on the two-factor future
 * flag, which is off here as in every suite that does not switch it on.
 */
describe('Admin user credential changes (PUT /admin/users/:id)', () => {
  let ctx: TestApp;
  let rq: Awaited<ReturnType<typeof createAdminClient>>;

  /** Seeds an active user with `PASSWORD`, with the given role codes. */
  const createUser = async (label: string, roles: string[] = []) => {
    const { adminUsers } = await seed(ctx.server, {
      adminUsers: [
        {
          firstname: 'Cred',
          lastname: label,
          email: `${label}-${randomUUID()}@strapi.io`,
          password: PASSWORD,
          roles,
        },
      ],
    });
    return adminUsers[0];
  };

  const loginAs = (email: string) => createAdminClient(ctx.server, { email, password: PASSWORD });

  const newEmail = () => `changed-${randomUUID()}@strapi.io`;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-user-credential-change',
      // Admin tokens are stored encrypted
      scaffold: (app) =>
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } }),
      seed: {
        adminRoles: [
          {
            name: USER_MANAGER_ROLE,
            code: USER_MANAGER_ROLE,
            description: 'Reads and updates users',
            permissions: [{ action: 'admin::users.read' }, { action: 'admin::users.update' }],
          },
        ],
        adminUsers: [SUPER_ADMIN],
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  describe("another user's email", () => {
    test("needs the acting admin's current password", async () => {
      const target = await createUser('email-missing');

      const res = await rq.put(`/admin/users/${target.id}`, { body: { email: newEmail() } });

      expect(res.status).toBe(400);
      expect(res.body.error.details).toEqual(MISSING_PASSWORD);
    });

    test("needs the acting admin's current password to be valid", async () => {
      const target = await createUser('email-wrong');

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { email: newEmail(), currentPassword: 'wrongPass123' },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.details).toEqual({ currentPassword: ['Invalid credentials'] });

      const stored = await rq.get(`/admin/users/${target.id}`);
      expect(stored.body.data.email).toBe(target.email);
    });

    test("changes with the acting admin's current password", async () => {
      const target = await createUser('email-ok');
      const email = newEmail();

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { email, currentPassword: SUPER_ADMIN_PASSWORD },
      });

      expect(res.status).toBe(200);
      expect(res.body.data.email).toBe(email);
    });

    test('needs nothing when the stored email is sent again', async () => {
      const target = await createUser('email-resend');

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { email: target.email.toUpperCase(), firstname: 'Resent' },
      });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ email: target.email, firstname: 'Resent' });
    });
  });

  describe("another user's password", () => {
    test("needs the acting admin's current password", async () => {
      const target = await createUser('password-missing');

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { password: 'NewPassword456' },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.details).toEqual(MISSING_PASSWORD);
    });

    test('signs the user out of every session once changed', async () => {
      const target = await createUser('password-revoke');
      const anonymous = createClient(ctx.server);

      const login = await anonymous.post('/admin/login', {
        body: { email: target.email, password: PASSWORD, rememberMe: true },
      });
      expect(login.status).toBe(200);
      const cookie = login.headers.getSetCookie().find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
      expect(cookie).toBeDefined();
      const refreshToken = cookie!.split(';')[0].split('=')[1];

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { password: 'NewPassword456', currentPassword: SUPER_ADMIN_PASSWORD },
      });
      expect(res.status).toBe(200);

      const refresh = await anonymous.post('/admin/access-token', {
        body: {},
        headers: { Cookie: `${REFRESH_COOKIE}=${refreshToken}` },
      });
      expect(refresh.status).toBe(401);
    });
  });

  test('other fields need no password', async () => {
    const target = await createUser('names');

    const res = await rq.put(`/admin/users/${target.id}`, {
      body: { firstname: 'Renamed', isActive: false },
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ firstname: 'Renamed', isActive: false });
  });

  describe('a request authenticated by an admin token', () => {
    const createTokenRequest = async () => {
      const created = await rq.post('/admin/admin-tokens', {
        body: {
          name: `credential-change-${randomUUID()}`,
          adminPermissions: [
            { action: 'admin::users.read', subject: null, conditions: [], properties: {} },
            { action: 'admin::users.update', subject: null, conditions: [], properties: {} },
          ],
        },
      });
      expect(created.status).toBe(201);
      return createClient(ctx.server, { token: created.body.data.accessKey });
    };

    test("cannot change a user's email", async () => {
      const target = await createUser('token-email');
      const token = await createTokenRequest();

      const res = await token.put(`/admin/users/${target.id}`, {
        body: { email: newEmail(), currentPassword: SUPER_ADMIN_PASSWORD },
      });

      expect(res.status).toBe(403);
    });

    test("cannot change a user's password", async () => {
      const target = await createUser('token-password');
      const token = await createTokenRequest();

      const res = await token.put(`/admin/users/${target.id}`, {
        body: { password: 'NewPassword456', currentPassword: SUPER_ADMIN_PASSWORD },
      });

      expect(res.status).toBe(403);
    });

    test("can still change a user's other fields", async () => {
      const target = await createUser('token-names');
      const token = await createTokenRequest();

      const res = await token.put(`/admin/users/${target.id}`, {
        body: { email: target.email, firstname: 'ViaToken' },
      });

      expect(res.status).toBe(200);
      expect(res.body.data.firstname).toBe('ViaToken');
    });

    // With two-factor authentication on, a role change is checked as a credential change
    // (`admin-mfa-user-credential-change.api-test.ts`); without it, nothing changes
    test("can still change a user's roles", async () => {
      const target = await createUser('token-roles', ['strapi-editor']);
      const token = await createTokenRequest();
      const author = await queryDb<{ id: number }>(ctx.server, 'admin::role', 'findOne', {
        where: { code: 'strapi-author' },
      });

      const res = await token.put(`/admin/users/${target.id}`, {
        body: { roles: [author.id] },
      });

      expect(res.status).toBe(200);
      expect(res.body.data.roles.map((role: { id: number }) => role.id)).toEqual([author.id]);
    });
  });

  describe('a super admin target', () => {
    test('cannot have its email changed by an admin who is not a super admin', async () => {
      const target = await createUser('super-target', ['strapi-super-admin']);
      const manager = await createUser('manager', [USER_MANAGER_ROLE]);
      const managerRequest = await loginAs(manager.email);

      const res = await managerRequest.put(`/admin/users/${target.id}`, {
        body: { email: newEmail(), currentPassword: PASSWORD },
      });

      expect(res.status).toBe(403);
    });

    test('can have its email changed by another super admin', async () => {
      const target = await createUser('super-target-ok', ['strapi-super-admin']);
      const email = newEmail();

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { email, currentPassword: SUPER_ADMIN_PASSWORD },
      });

      expect(res.status).toBe(200);
      expect(res.body.data.email).toBe(email);
    });
  });

  test('changing your own email through this route needs your current password', async () => {
    const self = await createUser('self', ['strapi-super-admin']);
    const selfRequest = await loginAs(self.email);

    const res = await selfRequest.put(`/admin/users/${self.id}`, { body: { email: newEmail() } });

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual(MISSING_PASSWORD);
  });
});
