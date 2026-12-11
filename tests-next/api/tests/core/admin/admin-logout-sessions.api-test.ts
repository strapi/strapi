import path from 'node:path';
import type { UID } from '@strapi/types';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { getAdminSecret, getCookie, REFRESH_COOKIE, superAdminLoginInfo } from './utils/sessions';
import { createClient, setupApp, type TestApp } from '../../helpers';

const sessionUID: UID.ContentType = 'admin::session';

interface Session {
  sessionId: string;
  userId: string;
  deviceId: string | null;
  status: string;
}

describe('Admin Logout Sessions', () => {
  let ctx: TestApp;
  let secret: string;

  const cookieName = REFRESH_COOKIE;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-logout-sessions',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-logout-revoke-failure.js'));
      },
    });
    secret = await getAdminSecret(ctx.server);
  });

  afterAll(stopAllServers);

  afterEach(async () => {
    if (ctx) {
      await queryDb(ctx.server, sessionUID, 'deleteMany', {});
    }
  });

  it('logout clears cookie even without refresh cookie present', async () => {
    // login and capture refresh cookie, then exchange for an access token
    const rq = createClient(ctx.server);
    const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName)!;
    const cookiePair = refreshCookie.split(';')[0];

    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body?.data?.token as string;

    // Use only Authorization header (no cookie) for logout
    const res = await rq.post('/admin/logout', { token: accessToken });
    expect(res.status).toBe(200);

    const cookie = getCookie(res, cookieName);
    expect(cookie).toBeDefined();
    // expired cookie is set
    expect(cookie).toMatch(/expires=/i);
  });

  it('logout clears the cookie and answers a 500 when the session cannot be revoked', async () => {
    const rq = createClient(ctx.server);
    const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginRes.status).toBe(200);

    const cookiePair = getCookie(loginRes, cookieName)!.split(';')[0];
    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body?.data?.token as string;

    await runInServer(ctx.server, 'admin-logout-revoke-failure', 'failNextRevoke');

    const res = await rq.post('/admin/logout', { token: accessToken });
    expect(res.status).toBe(500);
    expect(getCookie(res, cookieName)).toMatch(/expires=/i);

    // The revoke did not happen: the refresh session still works, and the admin was told so.
    // The exchange above rotated the refresh token, so the rotated one is the live one.
    const rotatedPair = (getCookie(tokenRes, cookieName) ?? cookiePair).split(';')[0];
    const stillValid = await rq.post('/admin/access-token', { headers: { Cookie: rotatedPair } });
    expect(stillValid.status).toBe(200);
  });

  const deviceId = '22222222-2222-4222-8222-222222222222';
  const deviceId2 = '33333333-3333-4333-8333-333333333333';
  it('logout with deviceId revokes only that device sessions', async () => {
    const rq = createClient(ctx.server);

    // Login with specific device
    const body = { ...superAdminLoginInfo, deviceId };
    const loginRes = await rq.post('/admin/login', { body });
    expect(loginRes.status).toBe(200);

    const refreshSetCookie = getCookie(loginRes, cookieName)!;
    const cookiePair = refreshSetCookie.split(';')[0];

    // Create another session with different device
    const loginRes2 = await rq.post('/admin/login', {
      body: { ...superAdminLoginInfo, deviceId: deviceId2 },
    });
    expect(loginRes2.status).toBe(200);

    // Logout targeting first device
    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body?.data?.token as string;

    const res = await rq.post('/admin/logout', { token: accessToken, body: { deviceId } });
    expect(res.status).toBe(200);

    // Verify sessions remaining belong only to the second device
    const sessions = await queryDb<Session[]>(ctx.server, sessionUID, 'findMany', {});
    expect(sessions.some((s) => s.deviceId === deviceId)).toBe(false);
    expect(sessions.some((s) => s.deviceId === deviceId2)).toBe(true);
  });

  it('logout without deviceId revokes all devices', async () => {
    const rq = createClient(ctx.server);

    const loginResA = await rq.post('/admin/login', {
      body: { ...superAdminLoginInfo, deviceId },
    });
    expect(loginResA.status).toBe(200);

    const loginResB = await rq.post('/admin/login', {
      body: { ...superAdminLoginInfo, deviceId: deviceId2 },
    });

    // Obtain an access token
    expect(loginResB.status).toBe(200);

    const maybeCookie = getCookie(loginResB, cookieName);

    const pair = maybeCookie!.split(';')[0];
    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: pair } });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body?.data?.token as string;

    const res = await rq.post('/admin/logout', { token: accessToken });
    expect(res.status).toBe(200);

    // Derive userId from the access token payload
    const decoded = jwt.verify(accessToken, secret) as {
      userId: string;
    };
    const userId = String(decoded.userId);

    const sessions = await queryDb<Session[]>(ctx.server, sessionUID, 'findMany', {
      where: { userId },
    });
    expect(sessions).toHaveLength(0);
  });

  it('logout revokes the current session when client deviceId differs from the session record (SSO-like)', async () => {
    const rq = createClient(ctx.server);
    const wrongClientDeviceId = '99999999-9999-4999-8999-999999999999';

    // SSO omits deviceId, so the server generates one.
    const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName)!;
    const cookiePair = refreshCookie.split(';')[0];
    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body?.data?.token as string;

    const decoded = jwt.verify(accessToken, secret) as {
      userId: string;
      sessionId: string;
    };
    const userId = String(decoded.userId);

    const sessionFromToken = await queryDb<Session | null>(ctx.server, sessionUID, 'findOne', {
      where: { sessionId: decoded.sessionId, status: 'active' },
    });
    expect(sessionFromToken?.deviceId).toEqual(expect.any(String));
    expect(sessionFromToken?.deviceId).not.toBe(wrongClientDeviceId);

    const res = await rq.post('/admin/logout', {
      token: accessToken,
      body: { deviceId: wrongClientDeviceId },
    });
    expect(res.status).toBe(200);

    const sessionsAfter = await queryDb<Session[]>(ctx.server, sessionUID, 'findMany', {
      where: { userId, deviceId: sessionFromToken!.deviceId, status: 'active' },
    });
    expect(sessionsAfter).toHaveLength(0);
  });

  it('SSO-like logout of device A leaves device B active', async () => {
    const rq = createClient(ctx.server);
    const wrongClientDeviceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const deviceB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    // Device A: omit deviceId so the server assigns one (SSO-like).
    const loginA = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginA.status).toBe(200);

    const loginB = await rq.post('/admin/login', {
      body: { ...superAdminLoginInfo, deviceId: deviceB },
    });
    expect(loginB.status).toBe(200);

    const refreshCookieA = getCookie(loginA, cookieName)!;
    const cookiePairA = refreshCookieA.split(';')[0];
    const tokenResA = await rq.post('/admin/access-token', { headers: { Cookie: cookiePairA } });
    expect(tokenResA.status).toBe(200);
    const accessTokenA = tokenResA.body?.data?.token as string;

    const decodedA = jwt.verify(accessTokenA, secret) as {
      userId: string;
      sessionId: string;
    };
    const userId = String(decodedA.userId);

    const sessionA = await queryDb<Session | null>(ctx.server, sessionUID, 'findOne', {
      where: { sessionId: decodedA.sessionId, status: 'active' },
    });
    expect(sessionA?.deviceId).toEqual(expect.any(String));
    expect(sessionA?.deviceId).not.toBe(wrongClientDeviceId);
    expect(sessionA?.deviceId).not.toBe(deviceB);

    const logoutA = await rq.post('/admin/logout', {
      token: accessTokenA,
      body: { deviceId: wrongClientDeviceId },
    });
    expect(logoutA.status).toBe(200);

    const sessionsAAfter = await queryDb<Session[]>(ctx.server, sessionUID, 'findMany', {
      where: { userId, deviceId: sessionA!.deviceId, status: 'active' },
    });
    expect(sessionsAAfter).toHaveLength(0);

    const sessionsBAfter = await queryDb<Session[]>(ctx.server, sessionUID, 'findMany', {
      where: { userId, deviceId: deviceB, status: 'active' },
    });
    expect(sessionsBAfter.length).toBeGreaterThan(0);

    const refreshCookieB = getCookie(loginB, cookieName)!;
    const cookiePairB = refreshCookieB.split(';')[0];
    const tokenResB = await rq.post('/admin/access-token', { headers: { Cookie: cookiePairB } });
    expect(tokenResB.status).toBe(200);

    const me = await rq.get('/admin/users/me', { token: tokenResB.body?.data?.token as string });
    expect(me.status).toBe(200);
  });

  it('device B remains valid after device-scoped logout of device A', async () => {
    const rq = createClient(ctx.server);

    const deviceA = '77777777-7777-4777-8777-777777777777';
    const deviceB = '88888888-8888-4888-8888-888888888888';

    // Create A and B sessions
    const loginA = await rq.post('/admin/login', {
      body: { ...superAdminLoginInfo, deviceId: deviceA },
    });
    expect(loginA.status).toBe(200);
    const loginB = await rq.post('/admin/login', {
      body: { ...superAdminLoginInfo, deviceId: deviceB },
    });
    expect(loginB.status).toBe(200);

    // Access via device B
    const refreshCookieB = getCookie(loginB, 'strapi_admin_refresh')!;
    const cookiePairB = refreshCookieB.split(';')[0];
    const accessFromB = await rq.post('/admin/access-token', { headers: { Cookie: cookiePairB } });
    expect(accessFromB.status).toBe(200);
    const rotatedRefreshCookieB = getCookie(accessFromB, cookieName)!;
    const rotatedCookiePairB = rotatedRefreshCookieB.split(';')[0];

    // Logout device A specifically
    const refreshCookieA = getCookie(loginA, 'strapi_admin_refresh')!;
    const cookiePairA = refreshCookieA.split(';')[0];
    const accessFromA = await rq.post('/admin/access-token', { headers: { Cookie: cookiePairA } });
    expect(accessFromA.status).toBe(200);
    const accessTokenA = accessFromA.body?.data?.token as string;

    const logoutA = await rq.post('/admin/logout', {
      token: accessTokenA,
      body: { deviceId: deviceA },
    });
    expect(logoutA.status).toBe(200);

    // Device B should still be able to exchange and access protected route
    const newAccessFromB = await rq.post('/admin/access-token', {
      headers: { Cookie: rotatedCookiePairB },
    });
    expect(newAccessFromB.status).toBe(200);
    const newAccessTokenB = newAccessFromB.body?.data?.token as string;

    const me = await rq.get('/admin/users/me', { token: newAccessTokenB });
    expect(me.status).toBe(200);
  });
});
