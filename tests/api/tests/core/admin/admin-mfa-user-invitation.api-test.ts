import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  createRequest,
  MFA_MODEL,
  readUserState,
  resetSharedMfaState,
  setSecuritySettings,
  setupMfaApp,
  superAdminLoginInfo,
  superAdminSession,
  totpFor,
  withStepUp,
  writeUserState,
  type LegacyRequest,
} from './utils/mfa';

const PASSWORD = 'Password123';

/**
 * Inviting a user and registering from the invitation with two-factor authentication on.
 *
 * `POST /admin/users` is held to the rules of a role change or a new invitation link: an admin API
 * token is refused, and an acting admin who has a second factor spends a `users.create` step-up,
 * which names no subject. `POST /admin/register` applies the checks of password login: refusals
 * are checked before anything is saved, and enforcement runs on the registered user. With the
 * feature off nothing changes: `admin-user.api-test.ts` and `admin-auth.api-test.ts` cover that.
 */
describe('Admin user invitations with two-factor authentication on', { timeout: 180_000 }, () => {
  let ctx: TestApp;
  const http = () => createRequest(ctx.server);

  let rq: LegacyRequest; // the enrolled super admin
  let superHeaders: Record<string, string>;
  let superAdminId: number;
  let editorRoleId: number;
  let recoveryCodes: string[] = [];

  const nextCode = () => {
    const code = recoveryCodes.shift();
    if (!code) throw new Error('test budget of recovery codes exhausted');
    return code;
  };

  const inviteBody = () => ({
    firstname: 'Invited',
    lastname: 'User',
    email: `invited-${randomUUID()}@strapi.io`,
    roles: [editorRoleId],
  });

  const postUser = (body: Record<string, unknown>, headers = superHeaders) =>
    http().post('/admin/users', { headers, body });

  const createStepUp = () => withStepUp(ctx.server, superHeaders, 'users.create', nextCode());

  /** An invited user who has not registered, created through the panel's route. */
  const invite = async () => {
    const res = await postUser(inviteBody(), await createStepUp());
    expect(res.statusCode).toBe(201);
    return res.body.data as { id: number; email: string; registrationToken: string };
  };

  const register = (registrationToken: string) =>
    http().post('/admin/register', {
      body: {
        registrationToken,
        userInfo: { firstname: 'Registered', lastname: 'User', password: PASSWORD },
      },
    });

  const storedUser = (id: number) =>
    queryDb<any>(ctx.server, 'admin::user', 'findOne', { where: { id } });

  /** Whether the invitation link still works, as the registration page reads it. */
  const invitationStillValid = async (registrationToken: string) =>
    (await http().get(`/admin/registration-info?registrationToken=${registrationToken}`))
      .statusCode === 200;

  beforeAll(async () => {
    ctx = await setupMfaApp({ name: 'admin-mfa-user-invitation' });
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

    const roles = await http().get('/admin/roles', { headers: superHeaders });
    editorRoleId = roles.body.data.find(
      (role: { code: string }) => role.code === 'strapi-editor'
    ).id;
  });

  afterAll(stopAllServers);

  describe('POST /admin/users', () => {
    test('is refused to an enrolled admin without a step-up, and creates nobody', async () => {
      const body = inviteBody();

      const res = await postUser(body);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });
      expect(
        await queryDb(ctx.server, 'admin::user', 'findOne', { where: { email: body.email } })
      ).toBeNull();
    });

    test('creates the user with a users.create step-up', async () => {
      const res = await postUser(inviteBody(), await createStepUp());

      expect(res.statusCode).toBe(201);
      expect(res.body.data.registrationToken).toEqual(expect.any(String));
    });

    test('does not accept a step-up obtained for another action', async () => {
      const res = await postUser(
        inviteBody(),
        await withStepUp(ctx.server, superHeaders, 'users.credentials', nextCode(), {
          subjectId: superAdminId,
        })
      );

      expect(res.statusCode).toBe(403);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });
    });

    test('is refused to an admin API token', async () => {
      const created = await http().post('/admin/admin-tokens', {
        headers: superHeaders,
        body: {
          name: `create-users-${randomUUID()}`,
          adminPermissions: [
            { action: 'admin::users.create', subject: null, conditions: [], properties: {} },
            { action: 'admin::users.read', subject: null, conditions: [], properties: {} },
          ],
        },
      });
      expect(created.statusCode).toBe(201);
      const token = createRequest(ctx.server, { token: created.body.data.accessKey });
      const body = inviteBody();

      const res = await token.post('/admin/users', { body });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.message).toBe('An API token cannot create a user');
      expect(
        await queryDb(ctx.server, 'admin::user', 'findOne', { where: { email: body.email } })
      ).toBeNull();
    });
  });

  describe('POST /admin/register while two-factor authentication is required', () => {
    beforeAll(async () => {
      await setSecuritySettings(ctx.server, {
        mfa: { mode: 'required', graceDays: 7 },
        trustedDevices: { enabled: true, days: 30 },
        passkeys: { enabled: true },
      });
    });

    test('registers an invited user and starts their grace period in the session', async () => {
      const invited = await invite();

      const res = await register(invited.registrationToken);

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toEqual(
        expect.objectContaining({
          token: expect.any(String),
          mfaEnrolmentRequired: true,
          mfaGraceUntil: expect.any(String),
        })
      );
      const state = await readUserState(ctx.server, invited.id);
      expect(state.graceUntil).not.toBeNull();
      expect((await storedUser(invited.id)).isActive).toBe(true);
    });

    test('refuses a locked invited user, keeping the lock and the invitation', async () => {
      const invited = await invite();
      await writeUserState(ctx.server, invited.id, {
        graceUntil: new Date(0),
        lockedAt: new Date(),
      });

      const res = await register(invited.registrationToken);

      expect(res.statusCode).toBe(403);
      expect(res.body.error.details).toEqual({ code: 'MFA_LOCKED' });
      expect((await readUserState(ctx.server, invited.id)).lockedAt).not.toBeNull();
      expect(await invitationStillValid(invited.registrationToken)).toBe(true);
      const stored = await storedUser(invited.id);
      expect(stored.isActive).toBe(false);
      expect(stored.password).toBeNull();
    });

    test('refuses an invited user whose grace period has run out, writing nothing', async () => {
      const invited = await invite();
      await writeUserState(ctx.server, invited.id, { graceUntil: new Date(0) });

      const res = await register(invited.registrationToken);

      expect(res.statusCode).toBe(403);
      expect(res.body.error.details).toEqual({ code: 'MFA_LOCKED' });
      expect((await readUserState(ctx.server, invited.id)).lockedAt).toBeNull();
      expect(await invitationStillValid(invited.registrationToken)).toBe(true);
      expect((await storedUser(invited.id)).password).toBeNull();
    });

    test('refuses an invited user who already has a second factor, saving nothing', async () => {
      const invited = await invite();
      await queryDb(ctx.server, MFA_MODEL.factor, 'create', {
        data: {
          userId: invited.id,
          type: 'totp',
          status: 'active',
          secret: 'not-a-real-secret',
          activatedAt: new Date(),
        },
      });

      const res = await register(invited.registrationToken);

      expect(res.statusCode).toBe(403);
      expect(res.body.error.message).toMatch(/already has two-factor authentication set up/);
      expect(await invitationStillValid(invited.registrationToken)).toBe(true);
      const stored = await storedUser(invited.id);
      expect(stored.isActive).toBe(false);
      expect(stored.password).toBeNull();
    });
  });
});
