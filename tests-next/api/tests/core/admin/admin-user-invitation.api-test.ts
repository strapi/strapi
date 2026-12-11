import { createHash, randomUUID } from 'node:crypto';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldConfig, seed, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../helpers';

const userUID: UID.ContentType = 'admin::user';
const PASSWORD = 'Password123';
const USER_MANAGER_ROLE = 'invitation-user-manager';
const USER_READER_ROLE = 'invitation-user-reader';

interface StoredUser {
  id: Data.ID;
  isActive: boolean;
  registrationToken: string | null;
  registrationTokenExpiresAt: string | null;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Admin invitation links: the token is returned in plain text once (on create, or when a new link
 * is issued), stored only as its sha256 with an expiry, refused once expired like an unknown one,
 * and cleared on registration. Issuing a new link follows the rules of a credential change on the
 * invited user. The two-factor step-up it also asks for is covered in
 * `admin-mfa-user-credential-change.api-test.ts`.
 */
describe('Admin user invitations', () => {
  let ctx: TestApp;
  let rq: Awaited<ReturnType<typeof createAdminClient>>;
  let editorRoleId: Data.ID;
  let superAdminRoleId: Data.ID;
  const publicRq = () => createClient(ctx.server);

  const stored = (id: Data.ID) =>
    queryDb<StoredUser>(ctx.server, userUID, 'findOne', { where: { id } });

  const invite = async (roles: Data.ID[] = [editorRoleId]) => {
    const res = await rq.post('/admin/users', {
      body: {
        firstname: 'Invited',
        lastname: 'User',
        email: `invited-${randomUUID()}@strapi.io`,
        roles,
      },
    });
    expect(res.status).toBe(201);
    return res.body.data as { id: Data.ID; email: string; registrationToken: string };
  };

  const registrationInfo = (token: string) =>
    publicRq().get(`/admin/registration-info?registrationToken=${token}`);

  const register = (token: string) =>
    publicRq().post('/admin/register', {
      body: {
        registrationToken: token,
        userInfo: { firstname: 'Invited', lastname: 'User', password: PASSWORD },
      },
    });

  /** Seeds an active user with `PASSWORD` and the given role codes, and logs in as them. */
  const loginAsNew = async (label: string, roles: string[]) => {
    const email = `${label}-${randomUUID()}@strapi.io`;
    await seed(ctx.server, {
      adminUsers: [{ firstname: 'Invite', lastname: label, email, password: PASSWORD, roles }],
    });
    return createAdminClient(ctx.server, { email, password: PASSWORD });
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-user-invitation',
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
          {
            name: USER_READER_ROLE,
            code: USER_READER_ROLE,
            description: 'Reads users',
            permissions: [{ action: 'admin::users.read' }],
          },
        ],
        adminUsers: [SUPER_ADMIN],
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);

    const roles = await rq.get('/admin/roles');
    const byCode = (code: string) =>
      roles.body.data.find((role: { code: string }) => role.code === code).id;
    editorRoleId = byCode('strapi-editor');
    superAdminRoleId = byCode('strapi-super-admin');
  });

  afterAll(stopAllServers);

  test('the create response carries the token once, the database only its hash', async () => {
    const invited = await invite();

    expect(invited.registrationToken).toEqual(expect.any(String));
    expect(invited).not.toHaveProperty('registrationTokenExpiresAt');

    const row = await stored(invited.id);
    expect(row.registrationToken).toBe(sha256(invited.registrationToken));
    const expiresIn = new Date(row.registrationTokenExpiresAt!).getTime() - Date.now();
    expect(expiresIn).toBeGreaterThan(7 * 24 * 60 * 60 * 1000 - 60_000);
    expect(expiresIn).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000);

    const info = await registrationInfo(invited.registrationToken);
    expect(info.status).toBe(200);
    expect(info.body.data).toMatchObject({ email: invited.email });

    // The stored hash is not a token
    expect((await registrationInfo(row.registrationToken!)).status).toBe(400);
  });

  test('reading users never returns the token or its expiry', async () => {
    const invited = await invite();

    const one = await rq.get(`/admin/users/${invited.id}`);
    expect(one.status).toBe(200);
    expect(one.body.data.isRegistrationPending).toBe(true);
    expect(one.body.data).not.toHaveProperty('registrationToken');
    expect(one.body.data).not.toHaveProperty('registrationTokenExpiresAt');

    const list = await rq.get('/admin/users', { query: { pageSize: 100 } });
    const listed = list.body.data.results.find((user: { id: Data.ID }) => user.id === invited.id);
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty('registrationToken');
    expect(listed).not.toHaveProperty('registrationTokenExpiresAt');
  });

  test('an expired token is refused exactly like an unknown one', async () => {
    const invited = await invite();
    await queryDb(ctx.server, userUID, 'update', {
      where: { id: invited.id },
      data: { registrationTokenExpiresAt: new Date(Date.now() - 1000) },
    });

    const expired = await registrationInfo(invited.registrationToken);
    const unknown = await registrationInfo('not-a-token');
    expect(expired.status).toBe(400);
    expect(expired.body).toEqual(unknown.body);

    const registering = await register(invited.registrationToken);
    expect(registering.status).toBe(400);
    expect((await stored(invited.id)).isActive).toBe(false);
  });

  test('registering clears the token and its expiry, and spends the link', async () => {
    const invited = await invite();

    expect((await register(invited.registrationToken)).status).toBe(200);

    const row = await stored(invited.id);
    expect(row).toMatchObject({
      isActive: true,
      registrationToken: null,
      registrationTokenExpiresAt: null,
    });
    expect((await registrationInfo(invited.registrationToken)).status).toBe(400);

    // Registered: no new link can be issued for them
    const again = await rq.post(`/admin/users/${invited.id}/registration-token`);
    expect(again.status).toBe(400);
    expect(again.body.error.message).toBe('This user has already registered');
  });

  test('a new link works once issued, and the previous one stops working', async () => {
    const invited = await invite();

    const res = await rq.post(`/admin/users/${invited.id}/registration-token`);
    expect(res.status).toBe(200);
    const { registrationToken, registrationTokenExpiresAt } = res.body.data;
    expect(registrationToken).not.toBe(invited.registrationToken);
    expect(new Date(registrationTokenExpiresAt).getTime()).toBeGreaterThan(Date.now());
    expect((await stored(invited.id)).registrationToken).toBe(sha256(registrationToken));

    expect((await registrationInfo(invited.registrationToken)).status).toBe(400);
    expect((await registrationInfo(registrationToken)).status).toBe(200);
    expect((await register(registrationToken)).status).toBe(200);
  });

  test('a new link revives an expired invitation', async () => {
    const invited = await invite();
    await queryDb(ctx.server, userUID, 'update', {
      where: { id: invited.id },
      data: { registrationTokenExpiresAt: new Date(Date.now() - 1000) },
    });

    const res = await rq.post(`/admin/users/${invited.id}/registration-token`);

    expect(res.status).toBe(200);
    expect((await registrationInfo(res.body.data.registrationToken)).status).toBe(200);
  });

  test('answers not found for an unknown user', async () => {
    const res = await rq.post('/admin/users/999999/registration-token');

    expect(res.status).toBe(404);
  });

  describe('who may issue a new link', () => {
    test('an admin who may update users, for a user who is not a super admin', async () => {
      const invited = await invite();
      const manager = await loginAsNew('manager-ok', [USER_MANAGER_ROLE]);

      const res = await manager.post(`/admin/users/${invited.id}/registration-token`);

      expect(res.status).toBe(200);
    });

    test('not an admin who may only read users', async () => {
      const invited = await invite();
      const reader = await loginAsNew('reader', [USER_READER_ROLE]);

      const res = await reader.post(`/admin/users/${invited.id}/registration-token`);

      expect(res.status).toBe(403);
      expect((await registrationInfo(invited.registrationToken)).status).toBe(200);
    });

    test('not an admin who is not a super admin, for an invited super admin', async () => {
      const invited = await invite([superAdminRoleId]);
      const manager = await loginAsNew('manager-super', [USER_MANAGER_ROLE]);

      const res = await manager.post(`/admin/users/${invited.id}/registration-token`);

      expect(res.status).toBe(403);
      expect(res.body.error.message).toBe(
        'Only a super admin can issue an invitation link for a super admin'
      );
      expect((await registrationInfo(invited.registrationToken)).status).toBe(200);
    });

    test('not a request authenticated by an admin API token', async () => {
      const invited = await invite();
      const created = await rq.post('/admin/admin-tokens', {
        body: {
          name: `invitation-${randomUUID()}`,
          adminPermissions: [
            { action: 'admin::users.read', subject: null, conditions: [], properties: {} },
            { action: 'admin::users.update', subject: null, conditions: [], properties: {} },
          ],
        },
      });
      expect(created.status).toBe(201);
      const token = createClient(ctx.server, { token: created.body.data.accessKey });

      const res = await token.post(`/admin/users/${invited.id}/registration-token`);

      expect(res.status).toBe(403);
      expect(res.body.error.message).toBe('An API token cannot issue an invitation link');
      expect((await registrationInfo(invited.registrationToken)).status).toBe(200);
    });
  });
});
