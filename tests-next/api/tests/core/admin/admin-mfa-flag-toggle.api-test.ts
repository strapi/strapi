import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  createRequest,
  MFA_MODEL,
  resetSharedMfaState,
  role,
  runMfaAction,
  sessionTokenFor,
  setCookieFor,
  setupMfaApp,
  totpFor,
  TRUST_COOKIE,
  user as seededUser,
  withStepUp,
} from './utils/mfa';

/**
 * The future flag is read at boot, so each step of these tests runs on its own boot of the app,
 * over the same database: the server restarts with the flag changed in the app's config. With the
 * flag off nothing of the feature runs, the `admin::user` lifecycles included: whatever happens to
 * an account meanwhile must not leave its two-factor data granting more than it should once the
 * flag is back on.
 *
 * Each boot is a new process, so nothing a boot loaded (the admin package's router inputs) carries
 * over to the next one.
 */
describe('Admin MFA across a future flag switch', () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  const email = 'mfa-flag-toggle@strapi.io';
  let password = 'Password123';
  let userId: number;
  let recoveryCodes: string[] = [];
  let trustCookie: string;

  /** Stops the server, sets the flag in the app's config, and starts it again on the same data. */
  const reboot = async (flagOn: boolean) => {
    await ctx.server.restart({
      beforeStart: () =>
        scaffoldConfig(ctx.app, 'features', { future: { unstableAdminMfa: flagOn } }),
    });
  };

  const login = (headers: Record<string, string> = {}) =>
    http().post('/admin/login', { body: { email, password }, headers });

  const trustedDevices = () =>
    queryDb(ctx.server, MFA_MODEL.trustedDevice, 'count', { where: { userId } });

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-flag-toggle',
      seed: {
        adminRoles: [role('mfa-flag-toggle-editor')],
        adminUsers: [seededUser(email, password, ['mfa-flag-toggle-editor'])],
      },
    });
    userId = ctx.seeded.adminUsers[1].id;
  });

  afterAll(stopAllServers);

  test('with the flag on: the account enrols and trusts a browser', async () => {
    await resetSharedMfaState(ctx.server);

    const token = await sessionTokenFor(ctx.server, email);
    const headers = { Authorization: `Bearer ${token}` };
    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, headers, 'mfa.enrol', { method: 'password', password }),
    });
    expect(enrol.statusCode).toBe(200);
    const verify = await http().post('/admin/mfa/enrol/verify', {
      body: { code: totpFor(enrol.body.data.secret) },
      headers,
    });
    expect(verify.statusCode).toBe(200);
    recoveryCodes = verify.body.data.recoveryCodes;

    const challenge = await login();
    expect(challenge.body.data.mfaRequired).toBe(true);
    const done = await http().post('/admin/login/mfa', {
      body: {
        challengeToken: challenge.body.data.challengeToken,
        code: recoveryCodes.shift(),
        trustDevice: true,
      },
    });
    expect(done.statusCode).toBe(200);
    trustCookie = setCookieFor(done, TRUST_COOKIE)!.split(';')[0];

    // The trust is honoured while the password stands
    const trusted = await login({ Cookie: trustCookie });
    expect(trusted.statusCode).toBe(200);
    expect(trusted.body.data.token).toEqual(expect.any(String));
  });

  test('with the flag off: the enrolled account signs in with its password, and changes it', async () => {
    await reboot(false);

    const res = await login();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.token).toEqual(expect.any(String));
    expect(res.body.data).not.toHaveProperty('mfaRequired');

    // Through the service: no two-factor lifecycle is subscribed to revoke the trust
    await runMfaAction(ctx.server, 'updateUser', { id: userId, data: { password: 'Changed456' } });
    password = 'Changed456';
  });

  test('with the flag back on: the trust granted under the old password is refused and deleted', async () => {
    await reboot(true);

    expect(await trustedDevices()).toBe(1);

    const res = await login({ Cookie: trustCookie });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.mfaRequired).toBe(true);
    expect(res.body.data.token).toBeUndefined();
    expect(setCookieFor(res, TRUST_COOKIE)).toMatch(new RegExp(`^${TRUST_COOKIE}=;`));
    expect(await trustedDevices()).toBe(0);

    // The factor itself survived the switch
    const done = await http().post('/admin/login/mfa', {
      body: { challengeToken: res.body.data.challengeToken, code: recoveryCodes.shift() },
    });
    expect(done.statusCode).toBe(200);
  });
});
