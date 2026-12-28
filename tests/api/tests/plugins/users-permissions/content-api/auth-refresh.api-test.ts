import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldPlugin, seed, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  request,
  setupApp,
  SUPER_ADMIN,
  type Response,
  type TestApp,
} from '../../../helpers';
import { enableRoleActions } from './utils/role-permissions';

let ctx: TestApp;

const internals = {
  user: {
    username: 'test-refresh',
    email: 'test-refresh@strapi.io',
    password: 'Test1234',
  },
};

const parseCookies = (res: Response) => res.headers.getSetCookie().join('\n');

const expectHttpOnlyCookie = (res: Response) => {
  const cookies = parseCookies(res);
  expect(cookies).toMatch(/strapi_up_refresh=/);
  expect(cookies.toLowerCase()).toMatch(/httponly/);
};

const expectNoCookie = (res: Response) => {
  const cookies = parseCookies(res);
  expect(cookies).not.toMatch(/strapi_up_refresh=/);
};

const createAuthRequest = () => createClient(ctx.server, { prefix: '/api/auth' });

const createAuthRequestWithToken = (jwt: string) =>
  createClient(ctx.server, { prefix: '/api/auth', token: jwt });

const loginUser = async (
  userInfo: { email: string; password: string } = internals.user,
  headers: Record<string, string> = {}
) => {
  return createAuthRequest().post('/local', {
    headers,
    body: { identifier: userInfo.email, password: userInfo.password },
  });
};

const loginAndGetAuthRequest = async (userInfo = internals.user) => {
  const loginRes = await loginUser(userInfo);
  return { loginRes, rqAuth: createAuthRequestWithToken(loginRes.body.jwt) };
};

// A new server, with its own database: `internals.user` is seeded in each one
const recreateStrapiInstance = async (
  config: { httpOnly?: boolean; enableRoutes?: Array<{ route: string; role: string }> } = {}
) => {
  await stopAllServers();
  ctx = await setupApp({
    name: config.httpOnly ? 'up-auth-refresh-httponly' : 'up-auth-refresh',
    scaffold(app) {
      scaffoldPlugin(app, 'users-permissions', {
        config: { jwtManagement: 'refresh', sessions: { httpOnly: config.httpOnly ?? false } },
      });
    },
    seed: { adminUsers: [SUPER_ADMIN], users: [internals.user] },
  });

  if (config.enableRoutes) {
    const adminRq = await createAdminClient(ctx.server, SUPER_ADMIN);
    for (const { route, role } of config.enableRoutes) {
      await enableRoleActions(adminRq, role, 'auth', [route]);
    }
  }
};

describe('Auth API (refresh mode httpOnly behaviour)', () => {
  beforeAll(async () => {
    await recreateStrapiInstance();
  });

  afterAll(stopAllServers);

  test('Default (httpOnly=false): returns jwt and refreshToken in JSON, no cookie set', async () => {
    const res = await loginUser();

    expect(res.status).toBe(200);
    expect(res.body.jwt).toEqual(expect.any(String));
    expect(res.body.refreshToken).toEqual(expect.any(String));
    expectNoCookie(res);
  });

  test('Per-request opt-in header sets cookie and omits refreshToken', async () => {
    const res = await loginUser(internals.user, { 'x-strapi-refresh-cookie': 'httpOnly' });

    expect(res.status).toBe(200);
    expect(res.body.jwt).toEqual(expect.any(String));
    expect(res.body.refreshToken).toBeUndefined();
    expectHttpOnlyCookie(res);
  });

  test('Config httpOnly=true: always sets cookie and omits refreshToken', async () => {
    await recreateStrapiInstance({ httpOnly: true });

    const res = await loginUser();

    expect(res.status).toBe(200);
    expect(res.body.jwt).toEqual(expect.any(String));
    expect(res.body.refreshToken).toBeUndefined();
    expectHttpOnlyCookie(res);
  });

  describe('Change Password (refresh mode responses)', () => {
    beforeAll(async () => {
      await recreateStrapiInstance();
    });
    test('Fails on unauthenticated request', async () => {
      const res = await request(ctx.server, '/api/auth/change-password', {
        method: 'POST',
        body: {},
      });

      expect(res.status).toBe(403);
      expect(res.body.error.name).toBe('ForbiddenError');
      expect(res.body.error.message).toBe('Forbidden');
    });

    test('Returns jwt and refreshToken after successful password change', async () => {
      // Create an isolated user for this test to avoid impacting other tests
      const isolatedUser = {
        username: 'test-refresh-change',
        email: 'test-refresh-change@strapi.io',
        password: 'Change1234!',
      };
      await seed(ctx.server, { users: [isolatedUser] });

      // Login to obtain a valid jwt to perform change-password
      const loginRes = await loginUser(isolatedUser);

      expect(loginRes.status).toBe(200);
      const jwt = loginRes.body.jwt;

      const rqAuth = createAuthRequestWithToken(jwt);

      const newPassword = 'Change12345!';
      const res = await rqAuth.post('/change-password', {
        body: {
          password: newPassword,
          passwordConfirmation: newPassword,
          currentPassword: isolatedUser.password,
        },
      });

      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));
      expect(res.body.refreshToken).toEqual(expect.any(String));

      // Can login with the new password afterwards
      const relogin = await loginUser({ ...isolatedUser, password: newPassword });
      expect(relogin.status).toBe(200);
    });

    test.each([
      {
        name: 'invalid confirm password',
        body: {
          password: 'newPassword',
          passwordConfirmation: 'somethingElse',
          currentPassword: 'Test12345!',
        },
        expectedMessage: 'Passwords do not match',
      },
      {
        name: 'invalid current password',
        body: {
          password: 'newPassword',
          passwordConfirmation: 'newPassword',
          currentPassword: 'badPassword',
        },
        expectedMessage: 'The provided current password is invalid',
      },
      {
        name: 'current and new password are the same',
        body: {
          password: 'Test1234',
          passwordConfirmation: 'Test1234',
          currentPassword: 'Test1234',
        },
        expectedMessage: 'Your new password must be different than your current password',
      },
    ])('Fails on $name', async ({ body, expectedMessage }) => {
      const { rqAuth } = await loginAndGetAuthRequest();
      const res = await rqAuth.post('/change-password', { body });
      expect(res.status).toBe(400);
      expect(res.body.error.name).toBe('ValidationError');
      expect(res.body.error.message).toBe(expectedMessage);
    });
  });

  describe('Refresh endpoint', () => {
    beforeAll(async () => {
      await recreateStrapiInstance({
        enableRoutes: [{ route: 'refresh', role: 'public' }],
      });
    });
    test('Missing refresh token returns 400 (public route)', async () => {
      const rqAuth = createAuthRequest();

      const res = await rqAuth.post('/refresh', { body: {} });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('Missing refresh token');
    });

    test('Invalid refresh token returns 401', async () => {
      const rqAuth = createAuthRequest();

      const res = await rqAuth.post('/refresh', { body: { refreshToken: 'not-a-valid-token' } });
      expect(res.status).toBe(401);
      expect(res.body.error.message).toBe('Invalid refresh token');
    });

    test('Success returns new jwt and rotated refreshToken in JSON by default', async () => {
      const rqAuth = createAuthRequest();

      // Login to get a refresh token (default httpOnly=false)
      const loginRes = await loginUser();
      expect(loginRes.status).toBe(200);
      const initialRefresh = loginRes.body.refreshToken;
      expect(initialRefresh).toEqual(expect.any(String));

      const refreshRes = await rqAuth.post('/refresh', { body: { refreshToken: initialRefresh } });
      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.jwt).toEqual(expect.any(String));
      expect(refreshRes.body.refreshToken).toEqual(expect.any(String));
      expect(refreshRes.body.refreshToken).not.toBe(initialRefresh);
    });

    test('returns 401 when replaying an already rotated refresh token', async () => {
      const rqAuth = createAuthRequest();

      const loginRes = await loginUser();
      expect(loginRes.status).toBe(200);
      const initialRefresh = loginRes.body.refreshToken;
      expect(initialRefresh).toEqual(expect.any(String));

      const refreshRes = await rqAuth.post('/refresh', { body: { refreshToken: initialRefresh } });
      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.jwt).toEqual(expect.any(String));
      expect(refreshRes.body.refreshToken).toEqual(expect.any(String));
      expect(refreshRes.body.refreshToken).not.toBe(initialRefresh);

      const replayRes = await rqAuth.post('/refresh', { body: { refreshToken: initialRefresh } });
      expect(replayRes.status).toBe(401);
      expect(replayRes.body.error.message).toBe('Invalid refresh token');
    });

    test('With httpOnly header, sets cookie and omits refreshToken in body', async () => {
      const rqAuth = createAuthRequest();

      // Login to get a refresh token first
      const loginRes = await loginUser();
      const initialRefresh = loginRes.body.refreshToken;

      const res = await rqAuth.post('/refresh', {
        headers: { 'x-strapi-refresh-cookie': 'httpOnly' },
        body: { refreshToken: initialRefresh },
      });

      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));
      expect(res.body.refreshToken).toBeUndefined();
      expectHttpOnlyCookie(res);
    });

    test('Cookie-based refresh works when httpOnly is configured', async () => {
      const rqAuth = createAuthRequest();

      const loginRes = await loginUser(internals.user, { 'x-strapi-refresh-cookie': 'httpOnly' });
      const cookieHeader = loginRes.headers.getSetCookie();

      const res = await rqAuth.post('/refresh', {
        headers: {
          Cookie: cookieHeader.filter(Boolean).join('; '),
          'x-strapi-refresh-cookie': 'httpOnly',
        },
        body: {},
      });
      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));
      expect(res.body.refreshToken).toBeUndefined();
      expectHttpOnlyCookie(res);
    });
  });

  describe('Logout endpoint', () => {
    beforeAll(async () => {
      await recreateStrapiInstance({
        enableRoutes: [
          { route: 'refresh', role: 'public' },
          { route: 'logout', role: 'authenticated' },
        ],
      });
    });
    test('Requires authentication', async () => {
      const rqAuth = createAuthRequest();
      const res = await rqAuth.post('/logout', { body: {} });
      expect([401, 403]).toContain(res.status);
      if (res.status === 401) {
        expect(res.body.error.message).toBe('Missing authentication');
      }
    });

    test('Authenticated logout responds ok and clears cookie when requested', async () => {
      // Login to get access jwt
      const loginRes = await loginUser();
      expect(loginRes.status).toBe(200);
      const jwt = loginRes.body.jwt;
      expect(typeof jwt).toBe('string');

      const rqAuthed = createAuthRequest();

      const res = await rqAuthed.post('/logout', {
        headers: { 'x-strapi-refresh-cookie': 'httpOnly', Authorization: `Bearer ${jwt}` },
        body: {},
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true });
      const cookies = parseCookies(res);
      expect(cookies).toMatch(/strapi_up_refresh=;/);
    });

    test('Logout invalidates refresh token', async () => {
      const rqAuth = createAuthRequest();

      // Login to get jwt and refresh token
      const loginRes = await loginUser();
      expect(loginRes.status).toBe(200);
      const jwt = loginRes.body.jwt;
      const refreshToken = loginRes.body.refreshToken;
      expect(typeof jwt).toBe('string');
      expect(typeof refreshToken).toBe('string');

      // Logout
      const rqAuthed = createAuthRequest();
      const logoutRes = await rqAuthed.post('/logout', {
        headers: { Authorization: `Bearer ${jwt}` },
        body: {},
      });
      expect(logoutRes.status).toBe(200);

      // Attempt to refresh with the old token should fail
      const refreshRes = await rqAuth.post('/refresh', { body: { refreshToken } });
      expect(refreshRes.status).toBe(401);
      expect(refreshRes.body.error.message).toBe('Invalid refresh token');
    });
  });
});
