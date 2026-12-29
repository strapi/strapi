import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  bearerFor,
  createRequest,
  MFA_MODEL,
  REFRESH_COOKIE,
  resetSharedMfaState,
  role,
  setCookieFor,
  setupMfaApp,
  superAdminLoginInfo,
  superAdminSession,
  totpFor,
  TRUST_COOKIE,
  user as seededUser,
  waitForNextTotpStep,
  withStepUp,
  type LegacyRequest,
} from './utils/mfa';

const DAY = 24 * 60 * 60 * 1000;

const cookiePair = (raw: string): string => raw.split(';')[0];

const cookieAttr = (raw: string, attr: string): string | undefined =>
  raw
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.toLowerCase().startsWith(`${attr.toLowerCase()}`))
    ?.split('=')
    .slice(1)
    .join('=');

describe('Admin MFA trusted devices', { timeout: 180_000 }, () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  let rq: LegacyRequest; // super admin, authenticated
  /** The super admin's login, for the step-ups it spends. */
  let superHeaders: Record<string, string>;
  let editor: { id: number; email: string };
  let editorPassword = 'Password123';
  let editorRecoveryCodes: string[] = [];
  let superAdminId: number;
  let superAdminSecret: string;

  const nextRecoveryCode = () => {
    const code = editorRecoveryCodes.shift();
    if (!code) throw new Error('test budget of recovery codes exhausted');
    return code;
  };

  const loginEditor = (
    headers: Record<string, string> = {},
    extraBody: Record<string, unknown> = {}
  ) =>
    http().post('/admin/login', {
      body: { email: editor.email, password: editorPassword, ...extraBody },
      headers,
    });

  /** Completes a challenge with the editor's next recovery code. */
  const completeChallenge = (challengeToken: string, body: Record<string, unknown> = {}) =>
    http().post('/admin/login/mfa', {
      body: { challengeToken, code: nextRecoveryCode(), ...body },
    });

  /** Challenge then complete with `trustDevice: true`; returns the trust cookie pair. */
  const grantTrust = async (): Promise<string> => {
    const challenge = await loginEditor();
    expect(challenge.body.data.mfaRequired).toBe(true);
    const res = await completeChallenge(challenge.body.data.challengeToken, { trustDevice: true });
    expect(res.statusCode).toBe(200);
    const raw = setCookieFor(res, TRUST_COOKIE);
    expect(raw).toBeDefined();
    return cookiePair(raw!);
  };

  /** A session minted for the enrolled editor, without a challenge. */
  const editorBearer = () => bearerFor(ctx.server, editor.email);

  const trustedRows = () =>
    queryDb<any[]>(ctx.server, MFA_MODEL.trustedDevice, 'findMany', {
      where: { userId: editor.id },
    });

  const putSettings = (body: Record<string, unknown>, headers?: Record<string, string>) =>
    rq({ url: '/admin/security-settings', method: 'PUT', body, headers });

  /** A downgrade by the enrolled super admin: a step-up with a fresh TOTP code, then the save. */
  const putSettingsWithStepUp = async (body: Record<string, unknown>) => {
    await waitForNextTotpStep();
    return putSettings(
      body,
      await withStepUp(
        ctx.server,
        superHeaders,
        'security-settings.downgrade',
        totpFor(superAdminSecret)
      )
    );
  };

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-trusted-devices',
      seed: {
        adminRoles: [role('mfa-trusted-devices-editor')],
        adminUsers: [
          seededUser('mfa-trusted-devices-editor@strapi.io', editorPassword, [
            'mfa-trusted-devices-editor',
          ]),
        ],
      },
    });
    ({ rq, headers: superHeaders } = await superAdminSession(ctx.server));

    const me = await rq({ url: '/admin/users/me', method: 'GET' });
    superAdminId = me.body.data.id;

    // The `defaults` test asserts this state exactly, which is not a fresh install's.
    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });

    [, editor] = ctx.seeded.adminUsers;

    // Enrol the editor over HTTP; keep the recovery codes for every later challenge.
    const headers = await editorBearer();
    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, headers, 'mfa.enrol', {
        method: 'password',
        password: editorPassword,
      }),
    });
    expect(enrol.statusCode).toBe(200);
    const verify = await http().post('/admin/mfa/enrol/verify', {
      body: { code: totpFor(enrol.body.data.secret) },
      headers,
    });
    expect(verify.statusCode).toBe(200);
    editorRecoveryCodes = verify.body.data.recoveryCodes;
    expect(editorRecoveryCodes).toHaveLength(10);
  });

  afterAll(stopAllServers);

  test('defaults: trusted devices enabled for 30 days', async () => {
    const res = await rq({ url: '/admin/security-settings', method: 'GET' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.trustedDevices).toEqual({ enabled: true, days: 30 });
  });

  test('PUT is per object: each key replaces its own object and leaves the other alone', async () => {
    const mfaOnly = await putSettings({
      mfa: { mode: 'off', graceDays: 7, requiredRoles: [] },
    });
    expect(mfaOnly.statusCode).toBe(200);
    expect(mfaOnly.body.data.trustedDevices).toEqual({ enabled: true, days: 30 });

    const lower = await putSettings({ trustedDevices: { enabled: true, days: 7 } });
    expect(lower.statusCode).toBe(200);
    expect(lower.body.data).toEqual({
      mfa: { mode: 'off', graceDays: 7, requiredRoles: [] },
      trustedDevices: { enabled: true, days: 7 },
      passkeys: { enabled: true },
    });

    const neither = await putSettings({});
    expect(neither.statusCode).toBe(400);

    // Raising is a downgrade: the (unenrolled) super admin steps up with the password.
    const raiseNoAuth = await putSettings({ trustedDevices: { enabled: true, days: 30 } });
    expect(raiseNoAuth.statusCode).toBe(400);
    expect(raiseNoAuth.body.error.details.code).toBe('MFA_REAUTH_REQUIRED');
    const raise = await putSettings(
      { trustedDevices: { enabled: true, days: 30 } },
      await withStepUp(ctx.server, superHeaders, 'security-settings.downgrade', {
        method: 'password',
        password: superAdminLoginInfo.password,
      })
    );
    expect(raise.statusCode).toBe(200);
    expect(raise.body.data.trustedDevices).toEqual({ enabled: true, days: 30 });
  });

  test.each([[0], [91], [7.5]])('days %j is rejected', async (days) => {
    const res = await putSettings({ trustedDevices: { enabled: true, days } });
    expect(res.statusCode).toBe(400);
  });

  test('the challenge response advertises the trust period', async () => {
    const res = await loginEditor();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.mfaRequired).toBe(true);
    expect(res.body.data.trustedDeviceDays).toBe(30);
    expect(setCookieFor(res, TRUST_COOKIE)).toBeUndefined();
  });

  describe('a trusted browser', () => {
    let trustCookie: string;
    let rowId: string;

    test('completing the challenge with trustDevice sets an httpOnly cookie scoped like the refresh cookie', async () => {
      const challenge = await loginEditor();
      const res = await completeChallenge(challenge.body.data.challengeToken, {
        trustDevice: true,
      });
      expect(res.statusCode).toBe(200);
      expect(typeof res.body.data.token).toBe('string');

      const raw = setCookieFor(res, TRUST_COOKIE)!;
      expect(raw).toBeDefined();
      expect(raw).toMatch(/httponly/i);
      expect(cookieAttr(raw, 'path')).toBe('/admin');
      const expires = new Date(cookieAttr(raw, 'expires')!).getTime();
      expect(expires).toBeGreaterThan(Date.now() + 29 * DAY);
      expect(expires).toBeLessThan(Date.now() + 31 * DAY);
      expect(setCookieFor(res, REFRESH_COOKIE)).toBeDefined();
      trustCookie = cookiePair(raw);

      const rows = await trustedRows();
      expect(rows).toHaveLength(1);
      expect(rows[0].tokenHash).not.toBe(trustCookie.split('=')[1]);
      expect(rows[0].lastUsedAt).toBeNull();
      rowId = String(rows[0].id);
    });

    test('logs in with the password alone and stamps lastUsedAt', async () => {
      const res = await loginEditor({ Cookie: trustCookie });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.mfaRequired).toBeUndefined();
      expect(typeof res.body.data.token).toBe('string');
      expect(setCookieFor(res, REFRESH_COOKIE)).toBeDefined();

      const [row] = await trustedRows();
      expect(row.lastUsedAt).not.toBeNull();
    });

    test('the list marks the presenting browser current and never carries the hash', async () => {
      const headers = await editorBearer();
      const withCookie = await http().get('/admin/mfa/trusted-devices', {
        headers: { ...headers, Cookie: trustCookie },
      });
      expect(withCookie.statusCode).toBe(200);
      expect(withCookie.body.data).toHaveLength(1);
      expect(withCookie.body.data[0]).toMatchObject({
        id: rowId,
        current: true,
        lastUsedAt: expect.any(String),
      });
      expect(withCookie.body.data[0]).not.toHaveProperty('tokenHash');
      expect(JSON.stringify(withCookie.body)).not.toContain(trustCookie.split('=')[1]);

      const anonymous = await http().get('/admin/mfa/trusted-devices', {
        headers,
      });
      expect(anonymous.body.data[0].current).toBe(false);

      const me = await http().get('/admin/mfa/me', { headers });
      expect(me.body.data.trustedDevicesEnabled).toBe(true);
    });

    test("another enrolled user's login ignores this cookie and clears it", async () => {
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

      const res = await http().post('/admin/login', {
        body: superAdminLoginInfo,
        headers: { Cookie: trustCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.mfaRequired).toBe(true);
      expect(setCookieFor(res, TRUST_COOKIE)).toMatch(new RegExp(`^${TRUST_COOKIE}=;`));

      // The editor's row is untouched.
      expect(await trustedRows()).toHaveLength(1);
    });

    test('/reset-password ignores the trust cookie and still advertises the trust period', async () => {
      await queryDb(ctx.server, 'admin::user', 'update', {
        where: { id: editor.id },
        data: {
          resetPasswordToken: 'trusted-devices-reset-token',
          resetPasswordTokenExpiresAt: new Date(Date.now() + 60_000),
        },
      });

      const res = await http().post('/admin/reset-password', {
        body: { resetPasswordToken: 'trusted-devices-reset-token', password: 'NewPassword456' },
        headers: { Cookie: trustCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.mfaRequired).toBe(true);
      expect(res.body.data.trustedDeviceDays).toBe(30);

      // Staged, not committed: until the second factor passes, the old password and the trusts
      // stand, so someone holding only the mailbox has changed nothing.
      expect(await trustedRows()).toHaveLength(1);
      const done = await completeChallenge(res.body.data.challengeToken);
      expect(done.statusCode).toBe(200);
      editorPassword = 'NewPassword456';

      // A reset is what you do when you believe the password is compromised, so it revokes every
      // trusted browser: one the attacker had already trusted must not keep skipping the second
      // factor with the new password.
      const again = await loginEditor({ Cookie: trustCookie });
      expect(again.body.data.mfaRequired).toBe(true);
      expect(await trustedRows()).toHaveLength(0);
    });

    test('revoking the current device clears the cookie and the next login is challenged again', async () => {
      // The reset above revoked the old trust, so this test grants its own.
      trustCookie = await grantTrust();
      rowId = String((await trustedRows())[0].id);

      const headers = await editorBearer();
      const revoke = await http().delete(`/admin/mfa/trusted-devices/${rowId}`, {
        headers: { ...headers, Cookie: trustCookie },
      });
      expect(revoke.statusCode).toBe(204);
      expect(setCookieFor(revoke, TRUST_COOKIE)).toMatch(new RegExp(`^${TRUST_COOKIE}=;`));
      expect(await trustedRows()).toHaveLength(0);

      const res = await loginEditor({ Cookie: trustCookie });
      expect(res.body.data.mfaRequired).toBe(true);
      expect(setCookieFor(res, TRUST_COOKIE)).toMatch(new RegExp(`^${TRUST_COOKIE}=;`));
    });

    test('a foreign or malformed row id is a 404', async () => {
      const headers = await editorBearer();
      const unknown = await http().delete('/admin/mfa/trusted-devices/999999', {
        headers,
      });
      expect(unknown.statusCode).toBe(404);
      const malformed = await http().delete('/admin/mfa/trusted-devices/abc', {
        headers,
      });
      expect(malformed.statusCode).toBe(404);

      // Ownership, not just existence: a row that belongs to someone else is a 404 too, not merely
      // "not found for a made-up id".
      const foreignRow = await queryDb<any>(ctx.server, MFA_MODEL.trustedDevice, 'create', {
        data: {
          userId: superAdminId,
          tokenHash: 'not-a-real-hash-super-admin',
          deviceId: null,
          deviceName: null,
          expiresAt: new Date(Date.now() + DAY),
          lastUsedAt: null,
        },
      });
      const foreign = await http().delete(`/admin/mfa/trusted-devices/${foreignRow.id}`, {
        headers,
      });
      expect(foreign.statusCode).toBe(404);
      expect(
        await queryDb(ctx.server, MFA_MODEL.trustedDevice, 'findOne', {
          where: { id: foreignRow.id },
        })
      ).not.toBeNull();
      await queryDb(ctx.server, MFA_MODEL.trustedDevice, 'deleteMany', {
        where: { id: foreignRow.id },
      });
    });
  });

  test("lowering days below a trust's age kills it at the next login and deletes the row", async () => {
    const cookie = await grantTrust();
    const [row] = await trustedRows();
    await queryDb(ctx.server, MFA_MODEL.trustedDevice, 'update', {
      where: { id: row.id },
      data: { createdAt: new Date(Date.now() - 10 * DAY) },
    });

    const lower = await putSettings({ trustedDevices: { enabled: true, days: 7 } });
    expect(lower.statusCode).toBe(200);

    const res = await loginEditor({ Cookie: cookie });
    expect(res.body.data.mfaRequired).toBe(true);
    expect(await trustedRows()).toHaveLength(0);

    // Restore. A longer trust is a downgrade, so the enrolled super admin steps up.
    const restore = await putSettingsWithStepUp({ trustedDevices: { enabled: true, days: 30 } });
    expect(restore.statusCode).toBe(200);
  });

  test('turning trusted devices off empties the table, ignores cookies and stops advertising trust', async () => {
    const cookie = await grantTrust();
    expect(await trustedRows()).toHaveLength(1);

    const off = await putSettings({ trustedDevices: { enabled: false, days: 30 } });
    expect(off.statusCode).toBe(200);
    expect(await trustedRows()).toHaveLength(0);

    const challenge = await loginEditor({ Cookie: cookie });
    expect(challenge.body.data.mfaRequired).toBe(true);
    expect(challenge.body.data.trustedDeviceDays).toBeNull();

    const completed = await completeChallenge(challenge.body.data.challengeToken, {
      trustDevice: true,
    });
    expect(completed.statusCode).toBe(200);
    expect(setCookieFor(completed, TRUST_COOKIE)).toBeUndefined();
    expect(await trustedRows()).toHaveLength(0);

    // Re-enable: a downgrade, so a step-up.
    const on = await putSettingsWithStepUp({ trustedDevices: { enabled: true, days: 30 } });
    expect(on.statusCode).toBe(200);
  });

  test("an administrator lists and revokes another user's trusted devices; a plain user is refused", async () => {
    await grantTrust();

    const list = await rq({ url: `/admin/mfa/users/${editor.id}/trusted-devices`, method: 'GET' });
    expect(list.statusCode).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).not.toHaveProperty('current');
    expect(list.body.data[0]).not.toHaveProperty('tokenHash');

    const headers = await editorBearer();
    const refused = await http().get(`/admin/mfa/users/${superAdminId}/trusted-devices`, {
      headers,
    });
    expect(refused.statusCode).toBe(403);

    const unknown = await rq({ url: '/admin/mfa/users/999999/trusted-devices', method: 'DELETE' });
    expect(unknown.statusCode).toBe(404);

    const revoke = await rq({
      url: `/admin/mfa/users/${editor.id}/trusted-devices`,
      method: 'DELETE',
    });
    expect(revoke.statusCode).toBe(204);
    expect(await trustedRows()).toHaveLength(0);

    const events = await queryDb<any[]>(ctx.server, MFA_MODEL.event, 'findMany', {
      where: { userId: editor.id, type: 'device_trust_revoked' },
      orderBy: { id: 'desc' },
    });
    expect(events[0].metadata).toMatchObject({ count: 1, byUserId: String(superAdminId) });
  });

  test('revoke all clears the cookie', async () => {
    const cookie = await grantTrust();
    const headers = await editorBearer();

    const res = await http().delete('/admin/mfa/trusted-devices', {
      headers: { ...headers, Cookie: cookie },
    });
    expect(res.statusCode).toBe(204);
    expect(setCookieFor(res, TRUST_COOKIE)).toMatch(new RegExp(`^${TRUST_COOKIE}=;`));
    expect(await trustedRows()).toHaveLength(0);
  });
});
