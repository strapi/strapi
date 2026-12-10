import { randomUUID } from 'node:crypto';

import { createStrapiInstance, superAdmin as superAdminInfo } from 'api-tests/strapi';
import { createAuthRequest, createRequest } from 'api-tests/request';
import { createAgent } from 'api-tests/agent';
import { createUtils } from 'api-tests/utils';
import type { Core } from '@strapi/types';

const PASSWORD = 'Password123';
const SUPER_ADMIN_PASSWORD = superAdminInfo.loginInfo.password;
const REFRESH_COOKIE = 'strapi_admin_refresh';
const MISSING_PASSWORD = {
  currentPassword: ["Your current password is required to change a user's email or password"],
};

type Request = Awaited<ReturnType<typeof createAuthRequest>>;

/**
 * PUT /admin/users/:id applies the profile's credential rules when it changes a user's email or
 * password. Each control is tested on its own. The rules do not depend on the two-factor future
 * flag, which is off here as in every suite that does not switch it on.
 */
describe('Admin user credential changes (PUT /admin/users/:id)', () => {
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  let rq: Request;
  let superAdminRoleId: number;
  let userManagerRoleId: number;
  const createdUserIds: number[] = [];

  const createUser = async (label: string, roles: number[] = []) => {
    const user = await utils.createUser({
      firstname: 'Cred',
      lastname: label,
      email: `${label}-${randomUUID()}@strapi.io`,
      password: PASSWORD,
      roles,
    });
    createdUserIds.push(user.id);
    return user as { id: number; email: string };
  };

  const loginAs = (email: string) =>
    createAuthRequest({ strapi, userInfo: { email, password: PASSWORD } });

  const newEmail = () => `changed-${randomUUID()}@strapi.io`;

  beforeAll(async () => {
    strapi = await createStrapiInstance({
      async bootstrap({ strapi: s }: { strapi: Core.Strapi }) {
        s.config.set('admin.rateLimit.enabled', false);
      },
    });
    strapi.config.set('admin.secrets.encryptionKey', 'test-encryption-key');
    utils = createUtils(strapi);
    rq = await createAuthRequest({ strapi });

    superAdminRoleId = (await utils.getSuperAdminRole()).id;
    const userManagerRole = await utils.createRole({
      name: `credential-change-user-manager-${randomUUID()}`,
      description: 'Reads and updates users',
    });
    userManagerRoleId = userManagerRole.id;
    await utils.assignPermissionsToRole(userManagerRoleId, [
      { action: 'admin::users.read' },
      { action: 'admin::users.update' },
    ]);
  });

  afterAll(async () => {
    await strapi.db.query('admin::api-token').deleteMany({ where: { kind: 'admin' } });
    await utils.deleteUsersById(createdUserIds);
    await utils.deleteRolesById([userManagerRoleId]);
    await strapi.destroy();
  });

  describe("another user's email", () => {
    test("needs the acting admin's current password", async () => {
      const target = await createUser('email-missing');

      const res = await rq.put(`/admin/users/${target.id}`, { body: { email: newEmail() } });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual(MISSING_PASSWORD);
    });

    test("needs the acting admin's current password to be valid", async () => {
      const target = await createUser('email-wrong');

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { email: newEmail(), currentPassword: 'wrongPass123' },
      });

      expect(res.statusCode).toBe(400);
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

      expect(res.statusCode).toBe(200);
      expect(res.body.data.email).toBe(email);
    });

    test('needs nothing when the stored email is sent again', async () => {
      const target = await createUser('email-resend');

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { email: target.email.toUpperCase(), firstname: 'Resent' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({ email: target.email, firstname: 'Resent' });
    });
  });

  describe("another user's password", () => {
    test("needs the acting admin's current password", async () => {
      const target = await createUser('password-missing');

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { password: 'NewPassword456' },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual(MISSING_PASSWORD);
    });

    test('signs the user out of every session once changed', async () => {
      const target = await createUser('password-revoke');
      const anonymous = createRequest({ strapi });

      const login = await anonymous.post('/admin/login', {
        body: { email: target.email, password: PASSWORD, rememberMe: true },
      });
      expect(login.statusCode).toBe(200);
      const setCookies: string[] = login.headers['set-cookie'] ?? [];
      const cookie = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
      expect(cookie).toBeDefined();
      const refreshToken = cookie!.split(';')[0].split('=')[1];

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { password: 'NewPassword456', currentPassword: SUPER_ADMIN_PASSWORD },
      });
      expect(res.statusCode).toBe(200);

      const refresh = await anonymous.post('/admin/access-token', {
        headers: { Cookie: `${REFRESH_COOKIE}=${refreshToken}` },
      });
      expect(refresh.statusCode).toBe(401);
    });
  });

  test('other fields need no password', async () => {
    const target = await createUser('names');

    const res = await rq.put(`/admin/users/${target.id}`, {
      body: { firstname: 'Renamed', isActive: false },
    });

    expect(res.statusCode).toBe(200);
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
      expect(created.statusCode).toBe(201);
      return createAgent(strapi, { token: created.body.data.accessKey });
    };

    test("cannot change a user's email", async () => {
      const target = await createUser('token-email');
      const token = await createTokenRequest();

      const res = await token.put(`/admin/users/${target.id}`, {
        body: { email: newEmail(), currentPassword: SUPER_ADMIN_PASSWORD },
      });

      expect(res.statusCode).toBe(403);
    });

    test("cannot change a user's password", async () => {
      const target = await createUser('token-password');
      const token = await createTokenRequest();

      const res = await token.put(`/admin/users/${target.id}`, {
        body: { password: 'NewPassword456', currentPassword: SUPER_ADMIN_PASSWORD },
      });

      expect(res.statusCode).toBe(403);
    });

    test("can still change a user's other fields", async () => {
      const target = await createUser('token-names');
      const token = await createTokenRequest();

      const res = await token.put(`/admin/users/${target.id}`, {
        body: { email: target.email, firstname: 'ViaToken' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.firstname).toBe('ViaToken');
    });
  });

  describe('a super admin target', () => {
    test('cannot have its email changed by an admin who is not a super admin', async () => {
      const target = await createUser('super-target', [superAdminRoleId]);
      const manager = await createUser('manager', [userManagerRoleId]);
      const managerRequest = await loginAs(manager.email);

      const res = await managerRequest.put(`/admin/users/${target.id}`, {
        body: { email: newEmail(), currentPassword: PASSWORD },
      });

      expect(res.statusCode).toBe(403);
    });

    test('can have its email changed by another super admin', async () => {
      const target = await createUser('super-target-ok', [superAdminRoleId]);
      const email = newEmail();

      const res = await rq.put(`/admin/users/${target.id}`, {
        body: { email, currentPassword: SUPER_ADMIN_PASSWORD },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.email).toBe(email);
    });
  });

  test('changing your own email through this route needs your current password', async () => {
    const self = await createUser('self', [superAdminRoleId]);
    const selfRequest = await loginAs(self.email);

    const res = await selfRequest.put(`/admin/users/${self.id}`, { body: { email: newEmail() } });

    expect(res.statusCode).toBe(400);
    expect(res.body.error.details).toEqual(MISSING_PASSWORD);
  });
});
