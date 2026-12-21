import { setTimeout as sleep } from 'node:timers/promises';

import type { UID } from '@strapi/types';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { queryDb, scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import { getAdminSecret, getCookie, REFRESH_COOKIE, superAdminLoginInfo } from './utils/sessions';
import { createClient, setupApp, type TestApp } from '../../helpers';

const sessionUID: UID.ContentType = 'admin::session';

describe('admin strategy', () => {
  let ctx: TestApp;

  const cookieName = REFRESH_COOKIE;

  beforeAll(async () => {
    ctx = await setupApp({ name: 'admin-strategy-sessions' });
  });

  afterAll(stopAllServers);

  it('accepts a valid access token', async () => {
    const rq = createClient(ctx.server);

    // Login to create refresh cookie, then exchange to get access token
    const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName);
    expect(refreshCookie).toBeDefined();

    // Forward cookie explicitly from the login response
    const cookiePair = refreshCookie!.split(';')[0];
    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(tokenRes.status).toBe(200);

    // Hitting an authenticated admin route should work with access token
    const accessToken = tokenRes.body?.data?.token as string;
    const okWithAccess = await rq.get('/admin/users/me', { token: accessToken });
    expect(okWithAccess.status).toBe(200);
  });

  it('rejects access token if session was revoked', async () => {
    const rq = createClient(ctx.server);
    const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName);
    const cookiePair = refreshCookie!.split(';')[0];

    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body?.data?.token as string;

    // Revoke all sessions for admin via logout
    const logoutRes = await rq.post('/admin/logout', { token: accessToken });
    expect(logoutRes.status).toBe(200);

    // Now the access token should be rejected by strategy
    const res = await rq.get('/admin/users/me', { token: accessToken });
    expect(res.status).toBe(401);
  });

  it('rejects Bearer refresh token (wrong token type)', async () => {
    const rq = createClient(ctx.server);
    const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginRes.status).toBe(200);

    // Extract refresh token from cookie instead of response body
    const refreshCookie = getCookie(loginRes, cookieName);
    expect(refreshCookie).toBeDefined();
    const refreshToken = refreshCookie!.split(';')[0].split('=')[1];

    const res = await rq.get('/admin/users/me', { token: refreshToken });
    expect(res.status).toBe(401);
  });

  it('rejects access token when the session record expires in DB', async () => {
    const rq = createClient(ctx.server);
    const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName);
    const cookiePair = refreshCookie!.split(';')[0];

    // Obtain an access token
    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body?.data?.token as string;

    // Decode access token to get sessionId and expire the session in DB
    const decoded = jwt.verify(accessToken, await getAdminSecret(ctx.server)) as {
      sessionId: string;
    };
    const { sessionId } = decoded;

    // Expire the session
    const expired = await queryDb(ctx.server, sessionUID, 'update', {
      where: { sessionId },
      data: { expiresAt: new Date(Date.now() - 60 * 1000) },
    });
    expect(expired).toMatchObject({ sessionId });

    // Now access should be rejected
    const res = await rq.get('/admin/users/me', { token: accessToken });
    expect(res.status).toBe(401);
  });
});

describe('admin strategy with short access token lifespan (expiry)', () => {
  let ctx: TestApp;

  const cookieName = REFRESH_COOKIE;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-strategy-sessions-expiry',
      scaffold(app) {
        scaffoldConfig(app, 'admin', { auth: { sessions: { accessTokenLifespan: 1 } } }); // 1 second
      },
    });
  });

  afterAll(stopAllServers);

  it('rejects expired access token after short TTL', async () => {
    const rq = createClient(ctx.server);
    const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName);
    const cookiePair = refreshCookie!.split(';')[0];
    const tokenRes = await rq.post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body?.data?.token as string;

    // Wait for TTL to elapse
    await sleep(1200);

    const res = await rq.get('/admin/users/me', { token: accessToken });
    expect(res.status).toBe(401);
  });
});
