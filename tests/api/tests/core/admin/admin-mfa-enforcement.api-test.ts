import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  createRequest,
  createRole,
  createUser,
  MFA_MODEL,
  runMfaAction,
  setSecuritySettings,
  setServerConfig,
  readUserState,
  requestStepUp,
  resetSharedMfaState,
  role,
  sessionTokenFor,
  setupMfaApp,
  superAdminLoginInfo,
  superAdminSession,
  totpFor,
  user as seededUser,
  waitForNextTotpStep,
  withStepUp,
  writeUserState,
  type LegacyRequest,
} from './utils/mfa';

describe('Admin MFA enforcement', { timeout: 180_000 }, () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  let rq: LegacyRequest; // super admin, authenticated
  /** The super admin's login, for the step-ups it spends. */
  let superHeaders: Record<string, string>;
  let editorRole: { id: number };
  let editor: { id: number; email: string };
  let superAdminId: number;
  const editorPassword = 'Password123';

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-enforcement',
      seed: {
        adminRoles: [role('mfa-enforcement-editor')],
        adminUsers: [
          seededUser('mfa-enforcement-editor@strapi.io', editorPassword, [
            'mfa-enforcement-editor',
          ]),
        ],
      },
    });
    ({ rq, headers: superHeaders } = await superAdminSession(ctx.server));

    const me = await rq({ url: '/admin/users/me', method: 'GET' });
    superAdminId = me.body.data.id;

    // The `defaults` test asserts this state exactly, which is not a fresh install's.
    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });

    [editorRole] = ctx.seeded.adminRoles;
    [, editor] = ctx.seeded.adminUsers;
  });

  afterAll(stopAllServers);

  const login = (email: string, password: string) =>
    http().post('/admin/login', { body: { email, password } });

  const setGrace = (userId: number, when: Date | null) =>
    writeUserState(ctx.server, userId, { graceUntil: when });

  test('defaults: off, 7 days, no required roles', async () => {
    const res = await rq({ url: '/admin/security-settings', method: 'GET' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({
      mfa: { mode: 'off', graceDays: 7, requiredRoles: [] },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: true },
      // No SSO-locked roles in this app, so no role is exempt.
      mfaExemptRoles: [],
    });
  });

  test('a core_store row whose key only looks like the policy key is never read as the policy', async () => {
    const read = async () => {
      const res = await rq({ url: '/admin/security-settings', method: 'GET' });
      expect(res.statusCode).toBe(200);
      return res.body.data;
    };
    const before = await read();

    // Other case, trailing space, accented, fullwidth: one collation or another matches each of
    // them to the real key in SQL (MySQL's default does all four)
    const lookalikes = [
      'core_admin_Security-Settings',
      'core_admin_security-settings ',
      'core_admin_sécurity-settings',
      'core_admin_ｓecurity-settings',
    ];
    const value = JSON.stringify({
      mfa: { mode: 'required', graceDays: 3 },
      trustedDevices: { enabled: false, days: 1 },
      passkeys: { enabled: false },
    });
    const created: Array<{ id: number }> = [];
    try {
      for (const key of lookalikes) {
        created.push(
          await queryDb<{ id: number }>(ctx.server, 'strapi::core-store', 'create', {
            data: { key, value, type: 'object', environment: null, tag: null },
          })
        );
      }

      expect(await read()).toEqual(before);
    } finally {
      await queryDb(ctx.server, 'strapi::core-store', 'deleteMany', {
        where: { id: { $in: created.map((row) => row.id) } },
      });
    }
  });

  test('the role API rejects mfaRequired', async () => {
    const res = await rq({
      url: `/admin/roles/${editorRole.id}`,
      method: 'PUT',
      body: { name: 'mfa_enforcement_editor', description: 'x', mfaRequired: true },
    });
    expect(res.statusCode).toBe(400);
    // The role schema refuses the key itself: it is set only through the security settings.
    expect(res.body.error.message).toMatch(/mfaRequired/);
  });

  test('an unenrolled super admin cannot switch to required', async () => {
    const res = await rq({
      url: '/admin/security-settings',
      method: 'PUT',
      body: { mfa: { mode: 'required', graceDays: 7, requiredRoles: [] } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.message).toBe(
      'Enrol in two-factor authentication before requiring it for others'
    );
  });

  test('graceDays outside 1..30 is rejected', async () => {
    const res = await rq({
      url: '/admin/security-settings',
      method: 'PUT',
      body: { mfa: { mode: 'optional', graceDays: 31, requiredRoles: [] } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.message).toMatch(/graceDays/);
  });

  describe('once the super admin is enrolled', () => {
    let superAdminSecret: string;
    let superAdminRecoveryCodes: string[] = [];

    const nextRecoveryCode = () => {
      const code = superAdminRecoveryCodes.shift();
      if (!code) throw new Error('test budget of recovery codes exhausted');
      return code;
    };

    /** An administrator acting on another user's factor spends a step-up naming that user
     * (Decision A). A recovery code each time, so no test waits for a fresh TOTP step. */
    const actorStepUp = (action: string, subjectId?: number) =>
      withStepUp(ctx.server, superHeaders, action, nextRecoveryCode(), { subjectId });

    beforeAll(async () => {
      const enrol = await rq({
        url: '/admin/mfa/enrol',
        method: 'POST',
        headers: await withStepUp(ctx.server, superHeaders, 'mfa.enrol', {
          method: 'password',
          password: superAdminLoginInfo.password,
        }),
      });
      expect(enrol.statusCode).toBe(200);
      superAdminSecret = enrol.body.data.secret;
      const verify = await rq({
        url: '/admin/mfa/enrol/verify',
        method: 'POST',
        body: { code: totpFor(superAdminSecret) },
      });
      expect(verify.statusCode).toBe(200);
      expect(verify.body.data.replaced).toBe(false);
      superAdminRecoveryCodes = verify.body.data.recoveryCodes;
    });

    // The query is sent the way the admin client sends it (qs indices).
    test('the impact of requiring a role with no users is zero', async () => {
      const emptyRole = await createRole(ctx.server, 'mfa-enforcement-empty');
      try {
        const res = await rq({
          url: `/admin/security-settings/mfa-impact?mode=optional&requiredRoles[0]=${emptyRole.id}`,
          method: 'GET',
        });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ affected: 0, enrolled: 0 });

        const editorOnly = await rq({
          url: `/admin/security-settings/mfa-impact?mode=optional&requiredRoles[0]=${editorRole.id}`,
          method: 'GET',
        });
        expect(editorOnly.body.data).toEqual({ affected: 1, enrolled: 0 });
      } finally {
        await rq({ url: `/admin/roles/${emptyRole.id}`, method: 'DELETE' });
      }
    });

    test("requiring the editor role starts a grace at the editor's next login", async () => {
      const put = await rq({
        url: '/admin/security-settings',
        method: 'PUT',
        body: { mfa: { mode: 'optional', graceDays: 2, requiredRoles: [String(editorRole.id)] } },
      });
      expect(put.statusCode).toBe(200);
      expect(put.body.data.mfa.requiredRoles).toEqual([String(editorRole.id)]);

      const res = await login(editor.email, editorPassword);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.mfaEnrolmentRequired).toBe(true);
      const graceUntil = new Date(res.body.data.mfaGraceUntil).getTime();
      expect(graceUntil).toBeGreaterThan(Date.now() + 47 * 60 * 60 * 1000);
      expect(graceUntil).toBeLessThan(Date.now() + 49 * 60 * 60 * 1000);

      const state = await readUserState(ctx.server, editor.id);
      expect(new Date(state.graceUntil).getTime()).toBe(graceUntil);
    });

    // Only the accounts the change adds are counted.
    test('with the editor role required, adding a role with no users adds nobody', async () => {
      const emptyRole = await createRole(ctx.server, 'mfa-enforcement-empty');
      try {
        const res = await rq({
          url: `/admin/security-settings/mfa-impact?mode=optional&requiredRoles[0]=${editorRole.id}&requiredRoles[1]=${emptyRole.id}`,
          method: 'GET',
        });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ affected: 0, enrolled: 0 });
      } finally {
        await rq({ url: `/admin/roles/${emptyRole.id}`, method: 'DELETE' });
      }
    });

    test('the editor sees required and the deadline on /mfa/me', async () => {
      const token = await sessionTokenFor(ctx.server, editor.email);
      const res = await http().get('/admin/mfa/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.required).toBe(true);
      expect(typeof res.body.data.graceUntil).toBe('string');
    });

    test("a super admin with users.update sees the editor's enforcement state, never the secrets", async () => {
      const res = await rq({ url: `/admin/users/${editor.id}`, method: 'GET' });
      expect(res.statusCode).toBe(200);
      expect(res.body.data).toHaveProperty('mfaGraceUntil');
      expect(res.body.data).toHaveProperty('mfaLockedAt', null);
      expect(res.body.data).toHaveProperty('mfaRequired', true);
      expect(res.body.data).not.toHaveProperty('mfaSecret');
      expect(res.body.data).not.toHaveProperty('mfaPendingSecret');
    });

    test('an expired grace locks the editor at login with MFA_LOCKED (403) and kills sessions', async () => {
      const token = await sessionTokenFor(ctx.server, editor.email);
      await setGrace(editor.id, new Date(Date.now() - 1000));

      const res = await login(editor.email, editorPassword);
      expect(res.statusCode).toBe(403);
      expect(res.body.error.details.code).toBe('MFA_LOCKED');

      const me = await http().get('/admin/users/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(me.statusCode).toBe(401);
    });

    test('unlocking needs a step-up of the acting administrator with their second factor', async () => {
      const bare = await rq({ url: `/admin/mfa/users/${editor.id}/unlock`, method: 'POST' });
      expect(bare.statusCode).toBe(400);
      expect(bare.body.error.details.code).toBe('MFA_REAUTH_REQUIRED');

      // Enrolled, so the password alone does not step up
      const passwordOnly = await requestStepUp(
        ctx.server,
        superHeaders,
        'mfa.users.unlock',
        { method: 'password', password: superAdminLoginInfo.password },
        { subjectId: editor.id }
      );
      expect(passwordOnly.statusCode).toBe(400);
      expect(passwordOnly.body.error.details.code).toBe('MFA_REAUTH_METHOD_NOT_ALLOWED');

      const wrongCode = await requestStepUp(
        ctx.server,
        superHeaders,
        'mfa.users.unlock',
        '000000',
        {
          subjectId: editor.id,
        }
      );
      expect(wrongCode.statusCode).toBe(400);

      // Inline credentials are refused rather than read
      const inline = await rq({
        url: `/admin/mfa/users/${editor.id}/unlock`,
        method: 'POST',
        body: { password: superAdminLoginInfo.password, code: '000000' },
      });
      expect(inline.statusCode).toBe(400);

      // Still locked: none of those did anything.
      expect((await login(editor.email, editorPassword)).statusCode).toBe(403);
    });

    test('unlocking from the users API lets the editor in again with a fresh grace', async () => {
      const unlockHeaders = await actorStepUp('mfa.users.unlock', editor.id);
      const twice = await rq({
        url: `/admin/mfa/users/${editor.id}/unlock`,
        method: 'POST',
        headers: unlockHeaders,
      });
      expect(twice.statusCode).toBe(204);

      // The token was spent by the unlock
      const replayed = await rq({
        url: `/admin/mfa/users/${editor.id}/unlock`,
        method: 'POST',
        headers: unlockHeaders,
      });
      expect(replayed.statusCode).toBe(403);
      expect(replayed.body.error.details.code).toBe('MFA_REAUTH_INVALID');

      const again = await rq({
        url: `/admin/mfa/users/${editor.id}/unlock`,
        method: 'POST',
        headers: await actorStepUp('mfa.users.unlock', editor.id),
      });
      expect(again.statusCode).toBe(400);
      expect(again.body.error.message).toBe('This account is not locked');

      const res = await login(editor.email, editorPassword);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.mfaEnrolmentRequired).toBe(true);
      expect(new Date(res.body.data.mfaGraceUntil).getTime()).toBeGreaterThan(Date.now());
    });

    test('the refresh exchange locks an expired grace: 401 and a cleared cookie', async () => {
      const loginRes = await login(editor.email, editorPassword);
      const cookie = (loginRes.headers['set-cookie'] as string[]).find((c) =>
        c.startsWith('strapi_admin_refresh=')
      );
      expect(cookie).toBeDefined();
      await setGrace(editor.id, new Date(Date.now() - 1000));

      const res = await http().post('/admin/access-token', {
        headers: { Cookie: cookie!.split(';')[0] },
      });
      expect(res.statusCode).toBe(401);
      const cleared = (res.headers['set-cookie'] as string[] | undefined)?.find((c) =>
        c.startsWith('strapi_admin_refresh=;')
      );
      expect(cleared).toBeDefined();

      // Recover for the following tests.
      const unlock = await rq({
        url: `/admin/mfa/users/${editor.id}/unlock`,
        method: 'POST',
        headers: await actorStepUp('mfa.users.unlock', editor.id),
      });
      expect(unlock.statusCode).toBe(204);
    });

    test('lowering the requirement needs a step-up', async () => {
      const noAuth = await rq({
        url: '/admin/security-settings',
        method: 'PUT',
        body: { mfa: { mode: 'optional', graceDays: 2, requiredRoles: [] } },
      });
      expect(noAuth.statusCode).toBe(400);
      // Not validation and not the self-lockout guard: specifically the downgrade gate.
      expect(noAuth.body.error.details.code).toBe('MFA_REAUTH_REQUIRED');

      // A fresh TOTP step: the beforeAll enrolment verify already consumed the current one, and
      // the account-wide replay guard means the same step's code can't be accepted twice.
      await waitForNextTotpStep();
      const withAuth = await rq({
        url: '/admin/security-settings',
        method: 'PUT',
        body: { mfa: { mode: 'optional', graceDays: 2, requiredRoles: [] } },
        headers: await withStepUp(
          ctx.server,
          superHeaders,
          'security-settings.downgrade',
          totpFor(superAdminSecret)
        ),
      });
      expect(withAuth.statusCode).toBe(200);
      expect(withAuth.body.data.mfa.requiredRoles).toEqual([]);
      // Required for selected roles with none selected requires nobody, so it reads as off.
      expect(withAuth.body.data.mfa.mode).toBe('off');
    });

    test('increasing graceDays needs a step-up', async () => {
      const noAuth = await rq({
        url: '/admin/security-settings',
        method: 'PUT',
        body: { mfa: { mode: 'optional', graceDays: 5, requiredRoles: [] } },
      });
      expect(noAuth.statusCode).toBe(400);
      // Not validation and not the self-lockout guard: specifically the downgrade gate.
      expect(noAuth.body.error.details.code).toBe('MFA_REAUTH_REQUIRED');

      await waitForNextTotpStep();
      const withAuth = await rq({
        url: '/admin/security-settings',
        method: 'PUT',
        body: { mfa: { mode: 'optional', graceDays: 5, requiredRoles: [] } },
        headers: await withStepUp(
          ctx.server,
          superHeaders,
          'security-settings.downgrade',
          totpFor(superAdminSecret)
        ),
      });
      expect(withAuth.statusCode).toBe(200);
      expect(withAuth.body.data.mfa.graceDays).toBe(5);
    });

    test('the super admin can replace their authenticator with a recovery code', async () => {
      // A fresh code set: regenerating takes a step-up; wait for a new step first.
      await waitForNextTotpStep();
      const regen = await rq({
        url: '/admin/mfa/recovery-codes',
        method: 'POST',
        headers: await withStepUp(
          ctx.server,
          superHeaders,
          'mfa.recovery-codes.regenerate',
          totpFor(superAdminSecret)
        ),
      });
      expect(regen.statusCode).toBe(200);
      const [recoveryCode] = regen.body.data.recoveryCodes;

      // Enrolled, so replacing the authenticator steps up with a second factor
      const enrol = await rq({
        url: '/admin/mfa/enrol',
        method: 'POST',
        headers: await withStepUp(ctx.server, superHeaders, 'mfa.enrol', recoveryCode),
      });
      expect(enrol.statusCode).toBe(200);
      const newSecret = enrol.body.data.secret;
      expect(newSecret).not.toBe(superAdminSecret);

      await waitForNextTotpStep();
      const verify = await rq({
        url: '/admin/mfa/enrol/verify',
        method: 'POST',
        body: { code: totpFor(newSecret) },
      });
      expect(verify.statusCode).toBe(200);
      expect(verify.body.data.replaced).toBe(true);
      superAdminSecret = newSecret;
    });

    test('a required, enrolled user cannot disable', async () => {
      const put = await rq({
        url: '/admin/security-settings',
        method: 'PUT',
        body: { mfa: { mode: 'required', graceDays: 2, requiredRoles: [] } },
      });
      expect(put.statusCode).toBe(200);

      // Refused before any step-up is spent
      const res = await rq({ url: '/admin/mfa/disable', method: 'POST', headers: superHeaders });
      expect(res.statusCode).toBe(403);
      expect(res.body.error.details.code).toBe('MFA_REQUIRED');
    });

    describe('an account whose only factor is a passkey', () => {
      let keyOnly: { id: number; email: string };

      beforeAll(async () => {
        // A relying party, so a stored passkey can be used; read on every request
        await setServerConfig(ctx.server, 'admin.auth.mfa.webauthn', {
          rpId: 'localhost',
          origins: ['http://localhost:1337'],
        });
        keyOnly = await createUser(ctx.server, 'mfa-enforcement-keyonly@strapi.io', 'Password123', [
          'mfa-enforcement-editor',
        ]);
        await queryDb(ctx.server, MFA_MODEL.factor, 'create', {
          data: {
            userId: keyOnly.id,
            type: 'passkey',
            status: 'active',
            credentialId: 'enforcement-keyonly-credential',
            publicKey: 'AQIDBA',
            counter: 0,
            name: 'Key',
            activatedAt: new Date(),
          },
        });
      });

      afterAll(async () => {
        await setServerConfig(ctx.server, 'admin.auth.mfa.webauthn', undefined);
      });

      const passkeysOn = (enabled: boolean) =>
        setSecuritySettings(ctx.server, {
          mfa: { mode: 'required', graceDays: 2 },
          trustedDevices: { enabled: true, days: 30 },
          passkeys: { enabled },
        });

      test('satisfies the requirement while passkeys are accepted', async () => {
        await passkeysOn(true);

        await expect(runMfaAction(ctx.server, 'enforce', { userId: keyOnly.id })).resolves.toEqual({
          outcome: 'none',
        });
        const res = await login(keyOnly.email, 'Password123');
        expect(res.body.data).toMatchObject({
          mfaRequired: true,
          factors: { totp: false, passkey: true },
        });
      });

      test('gets a grace period, and keeps its challenge, once passkeys are turned off', async () => {
        await passkeysOn(false);

        await expect(
          runMfaAction(ctx.server, 'enforce', { userId: keyOnly.id })
        ).resolves.toMatchObject({ outcome: 'grace' });
        // Still enrolled: the login challenges, and only a recovery code would answer
        const res = await login(keyOnly.email, 'Password123');
        expect(res.body.data).toMatchObject({
          mfaRequired: true,
          factors: { totp: false, passkey: false },
        });
        expect(
          await queryDb(ctx.server, MFA_MODEL.factor, 'count', {
            where: { userId: keyOnly.id, type: 'passkey' },
          })
        ).toBe(1);
      });

      test('the impact of turning passkeys off names the account', async () => {
        const res = await rq({ url: '/admin/security-settings/passkeys-impact', method: 'GET' });
        expect(res.body.data).toMatchObject({ passkeyOnlyUsers: 1 });
      });

      test('a required account cannot remove its last passkey', async () => {
        await passkeysOn(true);
        const [row] = await queryDb<any[]>(ctx.server, MFA_MODEL.factor, 'findMany', {
          where: { userId: keyOnly.id, type: 'passkey' },
        });
        const token = await sessionTokenFor(ctx.server, keyOnly.email);

        const res = await http().post('/admin/mfa/passkeys/remove', {
          body: { id: String(row.id) },
          headers: { Authorization: `Bearer ${token}` },
        });

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.code).toBe('MFA_REQUIRED');
      });
    });
  });
});
