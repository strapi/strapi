import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  bearerFor,
  createRequest,
  createUser,
  REAUTH_HEADER,
  resetSharedMfaState,
  runMfaAction,
  setupMfaApp,
  superAdminLoginInfo,
  superAdminSession,
  totpFor,
  withStepUp,
  type LegacyRequest,
} from './utils/mfa';

const PASSWORD = 'Password123';
const SUPER_ADMIN = 'strapi-super-admin';

/**
 * Email and password changes with two-factor authentication on. An admin who has a second factor
 * spends a step-up besides their current password, on the profile (`users.me.credentials`) and
 * through `PUT /admin/users/:id` (`users.credentials`, naming the user), on their own account as on
 * anyone else's. An admin with no local password steps up with a recent login. With the feature
 * off nothing changes: `admin-user-credential-change.api-test.ts` covers that app.
 */
describe('Admin credential changes with two-factor authentication on', { timeout: 180_000 }, () => {
  let ctx: TestApp;
  const http = () => createRequest(ctx.server);

  let rq: LegacyRequest; // the enrolled super admin
  let superHeaders: Record<string, string>;
  let superAdminId: number;
  let recoveryCodes: string[] = [];

  const nextCode = () => {
    const code = recoveryCodes.shift();
    if (!code) throw new Error('test budget of recovery codes exhausted');
    return code;
  };

  const newEmail = () => `changed-${randomUUID()}@strapi.io`;

  const targetIds: number[] = [];
  const createTarget = async (label: string, roles: string[] = []) => {
    const target = await createUser(
      ctx.server,
      `${label}-${randomUUID()}@strapi.io`,
      PASSWORD,
      roles
    );
    targetIds.push(target.id);
    return target;
  };

  /** A `users.credentials` step-up of the super admin, naming `subjectId`. */
  const credentialsStepUp = (subjectId: number) =>
    withStepUp(ctx.server, superHeaders, 'users.credentials', nextCode(), { subjectId });

  const putUser = (id: number, body: Record<string, unknown>, headers = superHeaders) =>
    http().put(`/admin/users/${id}`, { body, headers });

  beforeAll(async () => {
    ctx = await setupMfaApp({ name: 'admin-mfa-user-credential-change' });
    ({ rq, headers: superHeaders } = await superAdminSession(ctx.server));
    superAdminId = (await rq({ url: '/admin/users/me', method: 'GET' })).body.data.id;
    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });

    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, superHeaders, 'mfa.enrol', {
        method: 'password',
        password: superAdminLoginInfo.password,
      }),
    });
    const verify = await http().post('/admin/mfa/enrol/verify', {
      headers: superHeaders,
      body: { code: totpFor(enrol.body.data.secret) },
    });
    expect(verify.statusCode).toBe(200);
    recoveryCodes = verify.body.data.recoveryCodes;
  });

  afterAll(stopAllServers);

  describe('PUT /admin/users/:id by an enrolled admin', () => {
    test("another user's email is refused without a step-up", async () => {
      const target = await createTarget('other-email');

      const res = await putUser(target.id, {
        email: newEmail(),
        currentPassword: superAdminLoginInfo.password,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });
      const stored = await queryDb<any>(ctx.server, 'admin::user', 'findOne', {
        where: { id: target.id },
      });
      expect(stored.email).toBe(target.email);
    });

    test('their own password through :id is refused without a step-up', async () => {
      const res = await putUser(superAdminId, {
        password: 'Changed456',
        currentPassword: superAdminLoginInfo.password,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });
    });

    test("another user's email changes with the password and a step-up naming that user", async () => {
      const target = await createTarget('other-ok');
      const email = newEmail();

      const res = await putUser(
        target.id,
        { email, currentPassword: superAdminLoginInfo.password },
        await credentialsStepUp(target.id)
      );

      expect(res.statusCode).toBe(200);
      expect(res.body.data.email).toBe(email);
    });

    test('their own email changes through :id with the password and a step-up', async () => {
      const email = newEmail();

      const res = await putUser(
        superAdminId,
        { email, currentPassword: superAdminLoginInfo.password },
        await credentialsStepUp(superAdminId)
      );

      expect(res.statusCode).toBe(200);
      expect(res.body.data.email).toBe(email);
      // Put it back, so the super admin's login keeps working for the other suites' helpers
      const back = await putUser(
        superAdminId,
        { email: superAdminLoginInfo.email, currentPassword: superAdminLoginInfo.password },
        await credentialsStepUp(superAdminId)
      );
      expect(back.statusCode).toBe(200);
    });

    test('a step-up naming another user does not change this one', async () => {
      const target = await createTarget('wrong-subject');
      const someoneElse = await createTarget('someone-else');

      const res = await putUser(
        target.id,
        { email: newEmail(), currentPassword: superAdminLoginInfo.password },
        await credentialsStepUp(someoneElse.id)
      );

      expect(res.statusCode).toBe(403);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });
    });

    test('the step-up does not replace the current password', async () => {
      const target = await createTarget('no-password');

      const res = await putUser(
        target.id,
        { email: newEmail() },
        await credentialsStepUp(target.id)
      );

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual({
        currentPassword: ["Your current password is required to change a user's email or password"],
      });
    });

    test('other fields need no step-up', async () => {
      const target = await createTarget('names');

      const res = await putUser(target.id, { firstname: 'Renamed' });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.firstname).toBe('Renamed');
    });
  });

  describe('PUT /admin/users/me', () => {
    test('an enrolled admin changes their email with the password and a step-up, not a code', async () => {
      const email = newEmail();

      const withoutStepUp = await http().put('/admin/users/me', {
        headers: superHeaders,
        body: { email, currentPassword: superAdminLoginInfo.password },
      });
      expect(withoutStepUp.statusCode).toBe(400);
      expect(withoutStepUp.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });

      // A code in the body is refused: it travels as a step-up now
      const inline = await http().put('/admin/users/me', {
        headers: superHeaders,
        body: { email, currentPassword: superAdminLoginInfo.password, code: '123456' },
      });
      expect(inline.statusCode).toBe(400);

      const changed = await http().put('/admin/users/me', {
        headers: await withStepUp(ctx.server, superHeaders, 'users.me.credentials', nextCode()),
        body: { email, currentPassword: superAdminLoginInfo.password },
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.body.data.email).toBe(email);

      const back = await http().put('/admin/users/me', {
        headers: await withStepUp(ctx.server, superHeaders, 'users.me.credentials', nextCode()),
        body: { email: superAdminLoginInfo.email, currentPassword: superAdminLoginInfo.password },
      });
      expect(back.statusCode).toBe(200);
    });
  });

  test('an admin with a password and no factor needs the password only', async () => {
    const manager = await createTarget('manager', [SUPER_ADMIN]);
    const target = await createTarget('manager-target');
    const email = newEmail();

    const res = await putUser(
      target.id,
      { email, currentPassword: PASSWORD },
      await bearerFor(ctx.server, manager.email)
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.data.email).toBe(email);
  });

  test('an admin with no local password steps up with a recent login', async () => {
    const sso = await createTarget('sso', [SUPER_ADMIN]);
    await queryDb(ctx.server, 'admin::user', 'update', {
      where: { id: sso.id },
      data: { password: null },
    });
    const target = await createTarget('sso-target');
    const headers = await bearerFor(ctx.server, sso.email);

    const onSession = await putUser(target.id, { email: newEmail() }, headers);
    expect(onSession.statusCode).toBe(400);
    expect(onSession.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });

    const stepUp = await withStepUp(
      ctx.server,
      headers,
      'users.credentials',
      { method: 'recent-login' },
      { subjectId: target.id }
    );
    expect(stepUp[REAUTH_HEADER]).toEqual(expect.any(String));
    const email = newEmail();
    const res = await putUser(target.id, { email }, stepUp);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.email).toBe(email);
  });

  describe('a role change on PUT /admin/users/:id', () => {
    const roleIdOf = async (code: string) =>
      (await queryDb<{ id: number }>(ctx.server, 'admin::role', 'findOne', { where: { code } })).id;

    const storedRoleIds = async (id: number) => {
      const stored = await queryDb<{ roles: Array<{ id: number }> }>(
        ctx.server,
        'admin::user',
        'findOne',
        { where: { id }, populate: ['roles'] }
      );
      return stored.roles.map((role) => role.id).sort();
    };

    test('by an enrolled admin is refused without a step-up', async () => {
      const target = await createTarget('roles-refused', ['strapi-editor']);
      const before = await storedRoleIds(target.id);

      const res = await putUser(target.id, {
        roles: [await roleIdOf('strapi-author')],
        currentPassword: superAdminLoginInfo.password,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });
      expect(await storedRoleIds(target.id)).toEqual(before);
    });

    test('by an enrolled admin needs the current password besides the step-up', async () => {
      const target = await createTarget('roles-no-password', ['strapi-editor']);

      const res = await putUser(
        target.id,
        { roles: [await roleIdOf('strapi-author')] },
        await credentialsStepUp(target.id)
      );

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toHaveProperty('currentPassword');
    });

    test('by an enrolled admin goes through with the password and a step-up naming the user', async () => {
      const target = await createTarget('roles-ok', ['strapi-editor']);
      const authorId = await roleIdOf('strapi-author');

      const res = await putUser(
        target.id,
        { roles: [authorId], currentPassword: superAdminLoginInfo.password },
        await credentialsStepUp(target.id)
      );

      expect(res.statusCode).toBe(200);
      expect(await storedRoleIds(target.id)).toEqual([authorId]);
    });

    test('resending the stored roles needs no step-up', async () => {
      const target = await createTarget('roles-resend', ['strapi-editor']);

      const res = await putUser(target.id, {
        roles: [await roleIdOf('strapi-editor')],
        firstname: 'Resent',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.firstname).toBe('Resent');
    });

    test('of a super admin is refused to an admin who is not a super admin', async () => {
      const editorAdmin = await createTarget('roles-actor', ['strapi-editor']);
      await queryDb(ctx.server, 'admin::permission', 'create', {
        data: {
          action: 'admin::users.update',
          subject: null,
          conditions: [],
          properties: {},
          role: await roleIdOf('strapi-editor'),
        },
      });
      const superTarget = await createTarget('roles-super', [SUPER_ADMIN]);

      const res = await putUser(
        superTarget.id,
        { roles: [await roleIdOf('strapi-author')], currentPassword: PASSWORD },
        await bearerFor(ctx.server, editorAdmin.email)
      );

      expect(res.statusCode).toBe(403);
      expect(await storedRoleIds(superTarget.id)).toEqual([await roleIdOf(SUPER_ADMIN)]);
    });

    test('is refused to an admin API token', async () => {
      const target = await createTarget('roles-token', ['strapi-editor']);
      const created = await http().post('/admin/admin-tokens', {
        headers: superHeaders,
        body: {
          name: `roles-${randomUUID()}`,
          adminPermissions: [
            { action: 'admin::users.read', subject: null, conditions: [], properties: {} },
            { action: 'admin::users.update', subject: null, conditions: [], properties: {} },
          ],
        },
      });
      expect(created.statusCode).toBe(201);
      const token = createRequest(ctx.server, { token: created.body.data.accessKey });

      const res = await token.put(`/admin/users/${target.id}`, {
        body: { roles: [await roleIdOf('strapi-author')] },
      });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.message).toBe(
        "An API token cannot change a user's email, password or roles"
      );
    });
  });

  describe('POST /admin/users/:id/registration-token by an enrolled admin', () => {
    // An Enterprise license caps active admins, and the users above count against it: free their
    // seats so the panel can invite.
    beforeAll(async () => {
      for (const id of targetIds) {
        await runMfaAction(ctx.server, 'updateUser', { id, data: { isActive: false } });
      }

      // Each invitation below spends a step-up too: a fresh set of recovery codes for them
      const regenerated = await http().post('/admin/mfa/recovery-codes', {
        headers: await withStepUp(
          ctx.server,
          superHeaders,
          'mfa.recovery-codes.regenerate',
          nextCode()
        ),
      });
      expect(regenerated.statusCode).toBe(200);
      recoveryCodes = regenerated.body.data.recoveryCodes;
    });

    /** An invited user who has not registered, created through the panel's route. */
    const invite = async () => {
      const roles = await http().get('/admin/roles', { headers: superHeaders });
      const editor = roles.body.data.find(
        (role: { code: string }) => role.code === 'strapi-editor'
      );
      const res = await http().post('/admin/users', {
        headers: await withStepUp(ctx.server, superHeaders, 'users.create', nextCode()),
        body: {
          firstname: 'Invited',
          lastname: 'User',
          email: `invited-${randomUUID()}@strapi.io`,
          roles: [editor.id],
        },
      });
      expect(res.statusCode).toBe(201);
      return res.body.data as { id: number; registrationToken: string };
    };

    const regenerate = (id: number, headers = superHeaders) =>
      http().post(`/admin/users/${id}/registration-token`, { headers });

    test('is refused without a step-up, and the current link keeps working', async () => {
      const invited = await invite();

      const res = await regenerate(invited.id);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });
      const info = await http().get(
        `/admin/registration-info?registrationToken=${invited.registrationToken}`
      );
      expect(info.statusCode).toBe(200);
    });

    test('issues a new link with a step-up naming that user', async () => {
      const invited = await invite();

      const res = await regenerate(invited.id, await credentialsStepUp(invited.id));

      expect(res.statusCode).toBe(200);
      expect(res.body.data.registrationToken).toEqual(expect.any(String));
    });
  });
});
