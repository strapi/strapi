import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  createRequest,
  createSuperAdminRequest,
  MFA_MODEL,
  resetSharedMfaState,
  role,
  setupMfaApp,
  totpFor,
  user as seededUser,
  waitForNextTotpStep,
  withStepUp,
} from './utils/mfa';

/**
 * The base factor over real HTTP. The enforcement, trusted-device and passkey suites all use it as
 * scaffolding, but none of them asserted it: the wrong-code response, recovery codes being single
 * use and dying on regeneration, the replay guard, challenge single use, notices, and disable.
 *
 * Runs top to bottom on one enrolled account; recovery codes are spent where a TOTP code would
 * force a 30-second wait.
 */
describe('Admin MFA: the TOTP factor end to end', { timeout: 180_000 }, () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  let user: { id: number; email: string };
  let secret: string;
  let recoveryCodes: string[] = [];
  let superAdminId: number;
  const password = 'Password123';

  const nextRecoveryCode = () => {
    const code = recoveryCodes.shift();
    if (!code) throw new Error('test budget of recovery codes exhausted');
    return code;
  };

  const login = () => http().post('/admin/login', { body: { email: user.email, password } });

  const completeChallenge = (challengeToken: string, code: string) =>
    http().post('/admin/login/mfa', { body: { challengeToken, code } });

  const bearer = async () => {
    const challenge = await login();
    const done = await completeChallenge(challenge.body.data.challengeToken, nextRecoveryCode());
    return { Authorization: `Bearer ${done.body.data.token}` };
  };

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-totp',
      seed: {
        adminRoles: [role('mfa-totp-editor')],
        adminUsers: [seededUser('mfa-totp-editor@strapi.io', password, ['mfa-totp-editor'])],
      },
    });
    const rq = await createSuperAdminRequest(ctx.server);

    const me = await rq({ url: '/admin/users/me', method: 'GET' });
    superAdminId = me.body.data.id;
    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });

    [, user] = ctx.seeded.adminUsers;
  });

  afterAll(stopAllServers);

  test('enrols over HTTP and receives ten recovery codes', async () => {
    const first = await login();
    expect(first.statusCode).toBe(200);
    const headers = { Authorization: `Bearer ${first.body.data.token}` };

    // An account with no factor steps up with its password
    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, headers, 'mfa.enrol', { method: 'password', password }),
    });
    expect(enrol.statusCode).toBe(200);
    secret = enrol.body.data.secret;

    const verify = await http().post('/admin/mfa/enrol/verify', {
      body: { code: totpFor(secret) },
      headers,
    });
    expect(verify.statusCode).toBe(200);
    recoveryCodes = verify.body.data.recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);

    const me = await http().get('/admin/mfa/me', { headers });
    expect(me.body.data.enabled).toBe(true);
  });

  test('a password login now answers with a challenge, not a session', async () => {
    const res = await login();

    expect(res.statusCode).toBe(200);
    expect(res.body.data.mfaRequired).toBe(true);
    expect(res.body.data.challengeToken).toEqual(expect.any(String));
    expect(res.body.data).not.toHaveProperty('token');
  });

  test('a wrong code is refused with a translatable code, and the challenge survives it', async () => {
    const challenge = await login();
    const { challengeToken } = challenge.body.data;

    const wrong = await completeChallenge(challengeToken, '000000');
    expect(wrong.statusCode).toBe(400);
    expect(wrong.body.error.details).toEqual({ code: 'MFA_INVALID_CODE' });

    const right = await completeChallenge(challengeToken, nextRecoveryCode());
    expect(right.statusCode).toBe(200);
    expect(right.body.data.token).toEqual(expect.any(String));
  });

  test('a TOTP code completes a challenge once, and its step cannot be replayed', async () => {
    // Enrolment consumed the step it verified on.
    await waitForNextTotpStep();
    const code = totpFor(secret);

    const first = await login();
    const accepted = await completeChallenge(first.body.data.challengeToken, code);
    expect(accepted.statusCode).toBe(200);

    const second = await login();
    const replayed = await completeChallenge(second.body.data.challengeToken, code);
    expect(replayed.statusCode).toBe(400);
  });

  test('a recovery code works once', async () => {
    const code = nextRecoveryCode();

    const first = await login();
    expect((await completeChallenge(first.body.data.challengeToken, code)).statusCode).toBe(200);

    const second = await login();
    expect((await completeChallenge(second.body.data.challengeToken, code)).statusCode).toBe(400);
  });

  test('a challenge is single use, even after it succeeded', async () => {
    const challenge = await login();
    const { challengeToken } = challenge.body.data;

    expect((await completeChallenge(challengeToken, nextRecoveryCode())).statusCode).toBe(200);
    expect((await completeChallenge(challengeToken, nextRecoveryCode())).statusCode).toBe(400);
  });

  test('regenerating recovery codes kills every old one', async () => {
    const headers = await bearer();
    const stale = recoveryCodes[recoveryCodes.length - 1];

    const regenerated = await http().post('/admin/mfa/recovery-codes', {
      headers: await withStepUp(
        ctx.server,
        headers,
        'mfa.recovery-codes.regenerate',
        nextRecoveryCode()
      ),
    });
    expect(regenerated.statusCode).toBe(200);
    expect(regenerated.body.data.recoveryCodes).toHaveLength(10);

    const challenge = await login();
    expect((await completeChallenge(challenge.body.data.challengeToken, stale)).statusCode).toBe(
      400
    );

    recoveryCodes = regenerated.body.data.recoveryCodes;
  });

  test('a failed code reaches the account holder as a notice, and can be marked seen', async () => {
    // Signed in before the failure, as the holder would be: a login that began after an event may
    // not dismiss it while an older one is live (the next tests cover that rule), and the earlier
    // tests' logins are still live, so their notices are cleared first.
    await queryDb(ctx.server, MFA_MODEL.event, 'updateMany', {
      where: { userId: user.id },
      data: { seenAt: new Date() },
    });
    const headers = await bearer();
    const challenge = await login();
    await completeChallenge(challenge.body.data.challengeToken, '000000');

    const notices = await http().get('/admin/mfa/notices', { headers });
    expect(notices.statusCode).toBe(200);
    expect(notices.body.data.map((n: any) => n.type)).toContain('challenge_failed');

    const seen = await http().post('/admin/mfa/notices/seen', {
      body: {},
      headers,
    });
    expect(seen.statusCode).toBe(204);
    const after = await http().get('/admin/mfa/notices', { headers });
    expect(after.body.data).toEqual([]);
  });

  test("a session is not notified of its own login, and clearing its notices leaves the other session's", async () => {
    // The previous test's session cleared only what it could see, which leaves its own login
    // unseen for every other session; start from nothing.
    await queryDb(ctx.server, MFA_MODEL.event, 'updateMany', {
      where: { userId: user.id },
      data: { seenAt: new Date() },
    });
    // Each login spends a recovery code, so each records one `recovery_code_used`.
    const sessionA = await bearer();
    const sessionB = await bearer();
    const typesFor = async (headers: Record<string, string>) =>
      (await http().get('/admin/mfa/notices', { headers })).body.data.map((n: any) => n.type);

    expect(await typesFor(sessionA)).toEqual(['recovery_code_used']);
    expect(await typesFor(sessionB)).toEqual(['recovery_code_used']);

    await http().post('/admin/mfa/notices/seen', {
      body: {},
      headers: sessionA,
    });

    expect(await typesFor(sessionA)).toEqual([]);
    // Session B still has to hear about session A's login.
    expect(await typesFor(sessionB)).toEqual(['recovery_code_used']);

    await http().post('/admin/mfa/notices/seen', {
      body: {},
      headers: sessionB,
    });
  });

  test('a login keeps recognising its own events after POST /admin/access-token rotates it', async () => {
    // Every refresh mints a new session id. Ownership is keyed on the login family, so the
    // rotated session must still not be told about its own login, and other logins still must.
    await queryDb(ctx.server, MFA_MODEL.event, 'updateMany', {
      where: { userId: user.id },
      data: { seenAt: new Date() },
    });
    const typesFor = async (headers: Record<string, string>) =>
      (await http().get('/admin/mfa/notices', { headers })).body.data.map((n: any) => n.type);

    const challenge = await login();
    const done = await completeChallenge(challenge.body.data.challengeToken, nextRecoveryCode());
    const cookie = (done.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('strapi_admin_refresh='))!
      .split(';')[0];

    const refreshed = await http().post('/admin/access-token', {
      headers: { Cookie: cookie },
    });
    expect(refreshed.statusCode).toBe(200);
    const rotated = { Authorization: `Bearer ${refreshed.body.data.token}` };

    expect(await typesFor(rotated)).toEqual([]);

    // Its "mark all seen" must not clear its own login for the others.
    await http().post('/admin/mfa/notices/seen', { body: {}, headers: rotated });
    const other = await bearer();
    expect(await typesFor(other)).toEqual(['recovery_code_used']);
    await http().post('/admin/mfa/notices/seen', { body: {}, headers: other });
  });

  test('a newer login cannot clear a notice from before it began while an older login is live', async () => {
    await queryDb(ctx.server, MFA_MODEL.event, 'updateMany', {
      where: { userId: user.id },
      data: { seenAt: new Date() },
    });
    const failedTypes = async (headers: Record<string, string>) =>
      (await http().get('/admin/mfa/notices', { headers })).body.data
        .map((n: any) => n.type)
        .filter((type: string) => type === 'challenge_failed');

    const holder = await bearer();
    const challenge = await login();
    await completeChallenge(challenge.body.data.challengeToken, '000000');
    const newcomer = await bearer();

    await http().post('/admin/mfa/notices/seen', {
      body: {},
      headers: newcomer,
    });

    // The holder still sees the failed attempt the newcomer tried to dismiss, and can clear it.
    expect(await failedTypes(holder)).toEqual(['challenge_failed']);
    await http().post('/admin/mfa/notices/seen', { body: {}, headers: holder });
    expect(await failedTypes(holder)).toEqual([]);
  });

  test('a password reset commits only once the second factor passes', async () => {
    // Someone holding only the mailbox must not be able to change the password, or sign the holder
    // out, of an account whose second factor they do not have.
    const stageReset = async (token: string, newPassword: string) => {
      await queryDb(ctx.server, 'admin::user', 'update', {
        where: { id: user.id },
        data: {
          resetPasswordToken: token,
          resetPasswordTokenExpiresAt: new Date(Date.now() + 60_000),
        },
      });
      return http().post('/admin/reset-password', {
        body: { resetPasswordToken: token, password: newPassword },
      });
    };
    const loginWith = (pw: string) =>
      http().post('/admin/login', { body: { email: user.email, password: pw } });

    const holder = await bearer();
    const staged = await stageReset('totp-reset-one', 'Changed456');
    expect(staged.statusCode).toBe(200);
    expect(staged.body.data.mfaRequired).toBe(true);

    // Nothing changed yet: the old password still logs in, the new one does not, and the holder's
    // session still works.
    expect((await loginWith(password)).body.data.mfaRequired).toBe(true);
    expect((await loginWith('Changed456')).statusCode).toBe(400);
    expect((await http().get('/admin/mfa/me', { headers: holder })).statusCode).toBe(200);

    // The factor commits it: the new password works, the old one does not, sessions are gone.
    // TOTP codes here, not recovery codes: the suite's budget of those is spoken for.
    await waitForNextTotpStep();
    const done = await completeChallenge(staged.body.data.challengeToken, totpFor(secret));
    expect(done.statusCode).toBe(200);
    expect((await loginWith('Changed456')).body.data.mfaRequired).toBe(true);
    expect((await loginWith(password)).statusCode).toBe(400);
    expect((await http().get('/admin/mfa/me', { headers: holder })).statusCode).toBe(401);

    // Put the suite's password back the same way, so the tests after this one are unaffected.
    const back = await stageReset('totp-reset-two', password);
    await waitForNextTotpStep();
    expect(
      (await completeChallenge(back.body.data.challengeToken, totpFor(secret))).statusCode
    ).toBe(200);
  }, 120_000);

  test('disabling needs a step-up with a second factor, then login stops asking', async () => {
    const headers = await bearer();

    const noStepUp = await http().post('/admin/mfa/disable', { headers });
    expect(noStepUp.statusCode).toBe(400);
    expect(noStepUp.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });

    // The old inline credentials are refused, not ignored
    const inline = await http().post('/admin/mfa/disable', {
      body: { password, code: 'ABCDE-FGHJK' },
      headers,
    });
    expect(inline.statusCode).toBe(400);

    const disabled = await http().post('/admin/mfa/disable', {
      headers: await withStepUp(ctx.server, headers, 'mfa.disable', nextRecoveryCode()),
    });
    expect(disabled.statusCode).toBe(204);

    const res = await login();
    expect(res.body.data.token).toEqual(expect.any(String));
    expect(res.body.data).not.toHaveProperty('mfaRequired');
  });
});
