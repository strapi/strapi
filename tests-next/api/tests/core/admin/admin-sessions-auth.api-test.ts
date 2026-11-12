import type { Data, UID } from '@strapi/types';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { queryDb, seed, stopAllServers } from '@strapi/tests-shared';

import { getAdminSecret, getCookie, REFRESH_COOKIE, superAdminLoginInfo } from './utils/sessions';
import { createClient, setupApp, type Client, type TestApp } from '../../helpers';

const sessionUID: UID.ContentType = 'admin::session';
const userUID: UID.ContentType = 'admin::user';

interface TokenPayload extends jwt.JwtPayload {
  type: string;
  userId: string;
  sessionId: string;
}

/**
 * Tests for session based admin authentication
 * Focus: login/register issuing refresh cookie + access/refresh in body, and access-token exchange.
 */
describe('Admin Sessions Auth', () => {
  let ctx: TestApp;
  let rq: Client;
  let secret: string;

  const cookieName = REFRESH_COOKIE;

  beforeAll(async () => {
    ctx = await setupApp({ name: 'admin-sessions-auth' });
    rq = createClient(ctx.server);
    secret = await getAdminSecret(ctx.server);
  });

  afterAll(stopAllServers);

  const decode = (token: string) => jwt.verify(token, secret) as TokenPayload;

  describe('POST /admin/login (sessions enabled)', () => {
    const deviceId = '11111111-1111-4111-8111-111111111111';
    it('returns access token as primary token, also accessToken; sets refresh cookie (rememberMe=true)', async () => {
      const body = {
        email: superAdminLoginInfo.email,
        password: superAdminLoginInfo.password,
        deviceId,
        rememberMe: true,
      };

      const res = await rq.post('/admin/login', { body });

      expect(res.status).toBe(200);

      // Primary token should be access token when sessions are enabled
      expect(res.body.data.token).toEqual(expect.any(String));
      expect(res.body.data.accessToken).toEqual(expect.any(String));

      // refreshToken should not be in response body, only in cookie
      expect(res.body.data.refreshToken).toBeUndefined();

      // Cookie assertions
      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/httponly/i);
      expect(cookie).toMatch(/path=\/admin/i);

      // rememberMe=true should set an Expires
      expect(cookie).toMatch(/expires=/i);

      // Extract refresh token from cookie
      const refreshToken = cookie!.split(';')[0].split('=')[1];

      // Decode and validate tokens
      const accessPayload = decode(res.body.data.accessToken);
      expect(accessPayload).toMatchObject({
        type: 'access',
        userId: expect.any(String),
        sessionId: expect.any(String),
      });

      const refreshPayload = decode(refreshToken);
      expect(refreshPayload).toMatchObject({
        type: 'refresh',
        userId: accessPayload.userId,
        sessionId: accessPayload.sessionId,
      });

      // Session exists in DB
      const session = await queryDb<{ userId: string; origin: string; deviceId: string } | null>(
        ctx.server,
        sessionUID,
        'findOne',
        { where: { sessionId: refreshPayload.sessionId } }
      );

      expect(session).toBeTruthy();
      expect(session!.userId).toBe(String(accessPayload.userId));
      expect(session!.origin).toBe('admin');
      expect(session!.deviceId).toBe(body.deviceId);
    });

    it('sets session cookie (no Expires) when rememberMe is false', async () => {
      const res = await rq.post('/admin/login', {
        body: {
          email: superAdminLoginInfo.email,
          password: superAdminLoginInfo.password,
          rememberMe: false,
        },
      });

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie).not.toMatch(/expires=/i); // session cookie (no explicit Expires)
    });
  });

  describe('POST /admin/access-token', () => {
    it('exchanges refresh cookie for a new access token', async () => {
      // First login and capture refresh cookie
      const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
      expect(loginRes.status).toBe(200);

      const refreshSetCookie = getCookie(loginRes, cookieName);
      expect(refreshSetCookie).toBeDefined();

      // Forward cookie header explicitly to ensure the exchange gets the refresh token.
      const cookiePair = refreshSetCookie!.split(';')[0];
      const res = await rq.post('/admin/access-token', {
        headers: { Cookie: cookiePair },
      });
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

    it('returns 401 when refresh cookie is missing', async () => {
      const res = await rq.post('/admin/access-token');

      expect(res.status).toBe(401);
    });

    it('lets one of two overlapping refreshes win', async () => {
      const loginRes = await rq.post('/admin/login', { body: superAdmin.loginInfo });
      expect(loginRes.statusCode).toBe(200);

      const cookiePair = getCookie(loginRes, cookieName)!.split(';')[0];
      const [first, second] = await Promise.all([
        createRequest({ strapi }).post('/admin/access-token', { headers: { Cookie: cookiePair } }),
        createRequest({ strapi }).post('/admin/access-token', { headers: { Cookie: cookiePair } }),
      ]);

      const statuses = [first.statusCode, second.statusCode].sort();
      expect(statuses).toEqual([200, 401]);
    });
  });

  describe('Session Invalidation on User Operations', () => {
    const testUserInfo = {
      email: 'testuser@example.com',
      firstname: 'Test',
      lastname: 'User',
      password: 'TestPass123',
      roles: [],
    };
    const testUser2Info = {
      email: 'testuser2@example.com',
      firstname: 'Test2',
      lastname: 'User2',
      password: 'TestPass123',
      roles: [],
    };

    let testUserId: Data.ID;
    let superAdminToken: string;

    const createUser = async (userInfo: typeof testUserInfo) => {
      const { adminUsers } = await seed(ctx.server, { adminUsers: [userInfo] });
      return adminUsers[0].id;
    };

    beforeAll(async () => {
      // Login as super admin to perform user operations
      const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
      expect(loginRes.status).toBe(200);
      superAdminToken = loginRes.body.data.token;
    });

    beforeEach(async () => {
      testUserId = await createUser(testUserInfo);
    });

    afterEach(async () => {
      // Cleanup: delete the test users that still exist
      await queryDb(ctx.server, userUID, 'deleteMany', {
        where: { email: { $in: [testUserInfo.email, testUser2Info.email] } },
      });
    });

    it('invalidates all sessions when user is deleted', async () => {
      // Login as test user to create sessions
      const loginRes1 = await rq.post('/admin/login', {
        body: {
          email: 'testuser@example.com',
          password: 'TestPass123',
        },
      });
      expect(loginRes1.status).toBe(200);

      const userToken = loginRes1.body.data.token;

      // Verify user session is active
      const profileRes = await rq.get('/admin/users/me', { token: userToken });
      expect(profileRes.status).toBe(200);

      // Delete the user (should invalidate all sessions)
      const deleteRes = await rq.delete(`/admin/users/${testUserId}`, { token: superAdminToken });
      expect(deleteRes.status).toBe(200);

      // Try to use the user's token - should be invalid now
      const invalidProfileRes = await rq.get('/admin/users/me', { token: userToken });
      expect(invalidProfileRes.status).toBe(401);
    });

    it('bulk user deletion invalidates all affected user sessions', async () => {
      const testUser2Id = await createUser(testUser2Info);

      // Login as both users
      const loginRes1 = await rq.post('/admin/login', {
        body: { email: 'testuser@example.com', password: 'TestPass123' },
      });
      const loginRes2 = await rq.post('/admin/login', {
        body: { email: 'testuser2@example.com', password: 'TestPass123' },
      });
      expect(loginRes1.status).toBe(200);
      expect(loginRes2.status).toBe(200);

      const token1 = loginRes1.body.data.token;
      const token2 = loginRes2.body.data.token;

      // Verify both sessions work
      expect((await rq.get('/admin/users/me', { token: token1 })).status).toBe(200);
      expect((await rq.get('/admin/users/me', { token: token2 })).status).toBe(200);

      // Bulk delete users
      const deleteRes = await rq.post('/admin/users/batch-delete', {
        token: superAdminToken,
        body: { ids: [testUserId, testUser2Id] },
      });
      expect(deleteRes.status).toBe(200);

      // Both tokens should now be invalid
      expect((await rq.get('/admin/users/me', { token: token1 })).status).toBe(401);
      expect((await rq.get('/admin/users/me', { token: token2 })).status).toBe(401);
    });
  });
});
