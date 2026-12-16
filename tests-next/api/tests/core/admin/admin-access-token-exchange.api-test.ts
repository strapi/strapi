import jwt, { type JwtPayload } from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryDb, stopAllServers } from '@strapi/tests-shared';

import { request, setupApp, type RequestOptions, type Response, type TestApp } from '../../helpers';

import { getAdminSecret, superAdminLoginInfo as loginInfo } from './utils/sessions';

describe('Admin Access Token Exchange', () => {
  let ctx: TestApp;
  let secret: string;

  const cookieName = 'strapi_admin_refresh';

  const decode = (token: string) => jwt.verify(token, secret) as JwtPayload;

  const post = (url: string, options: Omit<RequestOptions, 'method'> = {}) =>
    request(ctx.server, url, { ...options, method: 'POST' });

  beforeAll(async () => {
    ctx = await setupApp({ name: 'admin-access-token-exchange' });

    secret = await getAdminSecret(ctx.server);
  });

  afterAll(stopAllServers);

  const getCookie = (res: Response, name: string): string | undefined => {
    const setCookies = res.headers.getSetCookie();
    return setCookies.find((c) => c.startsWith(`${name}=`));
  };

  it('returns 200 with an access token when using refresh cookie', async () => {
    // login and capture refresh cookie
    const loginRes = await post('/admin/login', { body: loginInfo });
    expect(loginRes.status).toBe(200);

    const setCookies = loginRes.headers.getSetCookie();
    const refreshCookie = setCookies.find((c) => c.startsWith(`strapi_admin_refresh=`));
    expect(refreshCookie).toBeDefined();

    const cookiePair = refreshCookie!.split(';')[0];

    // Forward the cookie header explicitly.
    const res = await post('/admin/access-token', { headers: { Cookie: cookiePair } });
    expect(res.status).toBe(200);

    const token = res.body?.data?.token;
    expect(token).toEqual(expect.any(String));

    const payload = decode(token);
    expect(payload).toMatchObject({
      type: 'access',
      userId: expect.any(String),
      sessionId: expect.any(String),
    });
  });

  it('child refresh cookie still works after parent rotation (multi-tab recovery path)', async () => {
    const loginRes = await post('/admin/login', { body: loginInfo });
    expect(loginRes.status).toBe(200);

    const originalCookiePair = getCookie(loginRes, cookieName)!.split(';')[0];

    const firstExchangeRes = await post('/admin/access-token', {
      headers: { Cookie: originalCookiePair },
    });
    expect(firstExchangeRes.status).toBe(200);

    const childCookiePair = getCookie(firstExchangeRes, cookieName)!.split(';')[0];
    expect(childCookiePair).not.toBe(originalCookiePair);

    // Parent replay is rejected (security fix).
    const replayRes = await post('/admin/access-token', {
      headers: { Cookie: originalCookiePair },
    });
    expect(replayRes.status).toBe(401);

    // A tab that lost the race can still refresh using the shared child cookie.
    const childExchangeRes = await post('/admin/access-token', {
      headers: { Cookie: childCookiePair },
    });
    expect(childExchangeRes.status).toBe(200);
    expect(childExchangeRes.body?.data?.token).toEqual(expect.any(String));
  });

  // Parent-row claim for two overlapping refreshes is the next layer of this stack.
  it.skip('concurrent access-token with same parent: one wins, loser gets 401, child cookie still valid', async () => {
    const loginRes = await post('/admin/login', { body: loginInfo });
    expect(loginRes.status).toBe(200);

    const parentCookiePair = getCookie(loginRes, cookieName)!.split(';')[0];

    const [firstRes, secondRes] = await Promise.all([
      post('/admin/access-token', {
        headers: { Cookie: parentCookiePair },
      }),
      post('/admin/access-token', {
        headers: { Cookie: parentCookiePair },
      }),
    ]);

    const statuses = [firstRes.status, secondRes.status].sort();
    expect(statuses).toEqual([200, 401]);

    const winner = firstRes.status === 200 ? firstRes : secondRes;
    const loser = firstRes.status === 200 ? secondRes : firstRes;
    expect(loser.status).toBe(401);

    const childCookiePair = getCookie(winner, cookieName)!.split(';')[0];
    expect(childCookiePair).not.toBe(parentCookiePair);

    // Simulates the client retry after 401: browser now shares the child cookie.
    const recoveryRes = await post('/admin/access-token', {
      headers: { Cookie: childCookiePair },
    });
    expect(recoveryRes.status).toBe(200);
    expect(recoveryRes.body?.data?.token).toEqual(expect.any(String));
  });

  it('rejects a stale parent cookie on repeated access-token attempts (no replay window)', async () => {
    const loginRes = await post('/admin/login', { body: loginInfo });
    expect(loginRes.status).toBe(200);

    const parentCookiePair = getCookie(loginRes, cookieName)!.split(';')[0];

    const firstExchangeRes = await post('/admin/access-token', {
      headers: { Cookie: parentCookiePair },
    });
    expect(firstExchangeRes.status).toBe(200);

    const replayAttempts = await Promise.all([
      post('/admin/access-token', {
        headers: { Cookie: parentCookiePair },
      }),
      post('/admin/access-token', {
        headers: { Cookie: parentCookiePair },
      }),
    ]);

    replayAttempts.forEach((res) => expect(res.status).toBe(401));
  });

  it('returns 401 when replaying an already rotated refresh cookie', async () => {
    const loginRes = await post('/admin/login', { body: loginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName);
    expect(refreshCookie).toBeDefined();

    const originalCookiePair = refreshCookie!.split(';')[0];

    const firstExchangeRes = await post('/admin/access-token', {
      headers: { Cookie: originalCookiePair },
    });
    expect(firstExchangeRes.status).toBe(200);
    expect(firstExchangeRes.body?.data?.token).toEqual(expect.any(String));

    const rotatedCookie = getCookie(firstExchangeRes, cookieName);
    expect(rotatedCookie).toBeDefined();
    expect(rotatedCookie!.split(';')[0]).not.toBe(originalCookiePair);

    const replayRes = await post('/admin/access-token', {
      headers: { Cookie: originalCookiePair },
    });
    expect(replayRes.status).toBe(401);
  });

  it('returns 401 for missing token (no cookie and no body)', async () => {
    const res = await post('/admin/access-token');

    expect(res.status).toBe(401);
  });

  it('returns 401 when idle window elapsed since parent token creation', async () => {
    const loginRes = await post('/admin/login', { body: loginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName)!;
    const pair = refreshCookie.split(';')[0];
    const refreshToken = pair.split('=')[1];

    const payload = decode(refreshToken);
    const sessionId = payload.sessionId as string;

    await queryDb(ctx.server, 'admin::session', 'update', {
      where: { sessionId },
      data: { createdAt: new Date(Date.now() - (7 * 24 * 60 * 60 * 1000 + 60 * 1000)) },
    });

    const res = await post('/admin/access-token', {
      headers: { Cookie: pair },
    });
    expect(res.status).toBe(401);
  });

  it('returns 401 when max family window elapsed', async () => {
    const loginRes = await post('/admin/login', { body: loginInfo });
    expect(loginRes.status).toBe(200);

    const refreshCookie = getCookie(loginRes, cookieName)!;
    const pair = refreshCookie.split(';')[0];
    const refreshToken = pair.split('=')[1];
    const payload = decode(refreshToken);
    const sessionId = payload.sessionId as string;

    await queryDb(ctx.server, 'admin::session', 'update', {
      where: { sessionId },
      data: { absoluteExpiresAt: new Date(Date.now() - 1000) },
    });

    const res = await post('/admin/access-token', {
      headers: { Cookie: pair },
    });
    expect(res.status).toBe(401);
  });

  it('rotates refresh token and preserves remember-me cookie persistence', async () => {
    // Login with rememberMe=true -> persistent cookie expected
    const loginRes = await post('/admin/login', {
      body: { ...loginInfo, rememberMe: true },
    });
    expect(loginRes.status).toBe(200);

    const initialCookie = getCookie(loginRes, cookieName)!;
    expect(initialCookie).toMatch(/expires=/i);

    // Exchange for an access token (this should rotate refresh token)
    const pair = initialCookie.split(';')[0];
    const tokenRes = await post('/admin/access-token', {
      headers: { Cookie: pair },
    });
    expect(tokenRes.status).toBe(200);

    // Set-Cookie should carry a persistent expiry after rotation
    const rotatedCookie = getCookie(tokenRes, cookieName)!;
    expect(rotatedCookie).toBeDefined();
    expect(rotatedCookie).toMatch(/expires=/i);
    // Token string in cookie should change after rotation
    expect(rotatedCookie.split(';')[0]).not.toBe(pair);
  });

  it('rotates refresh token and keeps session cookie when rememberMe=false', async () => {
    // Login without rememberMe -> session cookie expected
    const loginRes = await post('/admin/login', {
      body: { ...loginInfo, rememberMe: false },
    });
    expect(loginRes.status).toBe(200);

    const cookie = getCookie(loginRes, cookieName)!;
    expect(cookie).toBeDefined();
    expect(cookie).not.toMatch(/expires=/i);

    // Exchange for an access token; rotated cookie should also be a session cookie
    const pair = cookie.split(';')[0];
    const tokenRes = await post('/admin/access-token', {
      headers: { Cookie: pair },
    });
    expect(tokenRes.status).toBe(200);

    const rotated = getCookie(tokenRes, cookieName)!;
    expect(rotated).toBeDefined();
    expect(rotated).not.toMatch(/expires=/i);
    // Token string in cookie should change after rotation
    expect(rotated.split(';')[0]).not.toBe(pair);
  });

  it('returns 401 when refresh cookie is invalid', async () => {
    const res = await post('/admin/access-token', {
      headers: { Cookie: `${cookieName}=invalid.jwt` },
    });
    expect(res.status).toBe(401);
  });
});
