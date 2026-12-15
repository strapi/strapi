import jwtLib from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryDb, scaffoldPlugin, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../../helpers';
import { enableRoleActions } from './utils/role-permissions';

let ctx: TestApp;

const internals = {
  user: {
    username: 'sessions-user',
    email: 'sessions-user@strapi.io',
    password: 'Test1234',
  },
  otherUser: {
    username: 'sessions-other',
    email: 'sessions-other@strapi.io',
    password: 'Test1234',
  },
};

const createAuthRequest = (token?: string) =>
  createClient(ctx.server, { prefix: '/api/auth', token });

const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const loginUser = async (userInfo = internals.user) => {
  return createAuthRequest().post('/local', {
    body: { identifier: userInfo.email, password: userInfo.password },
    headers: { 'User-Agent': CHROME_UA },
  });
};

const sessionIdFromToken = (token: string) =>
  (jwtLib.decode(token) as jwtLib.JwtPayload).sessionId as string;

const deleteUsersPermissionsSessions = () =>
  queryDb(ctx.server, 'admin::session', 'deleteMany', {
    where: { origin: 'users-permissions' },
  });

const startStrapiInstance = async ({
  name,
  jwtManagement = 'refresh',
  enableRoutes = [],
  users,
}: {
  name: string;
  jwtManagement?: string;
  enableRoutes?: Array<{ route: string; role: string }>;
  users: Array<{ username: string; email: string; password: string }>;
}) => {
  ctx = await setupApp({
    name,
    scaffold(app) {
      scaffoldPlugin(app, 'users-permissions', {
        config: { jwtManagement, sessions: { httpOnly: false } },
      });
    },
    seed: { adminUsers: [SUPER_ADMIN], users },
  });

  const adminRq = await createAdminClient(ctx.server, SUPER_ADMIN);
  for (const { route, role } of enableRoutes) {
    await enableRoleActions(adminRq, role, 'auth', [route]);
  }
};

describe('UP Content API - Active Sessions', () => {
  describe('refresh mode', () => {
    beforeAll(async () => {
      await startStrapiInstance({
        name: 'up-auth-sessions-refresh',
        jwtManagement: 'refresh',
        enableRoutes: [
          { route: 'refresh', role: 'public' },
          { route: 'logout', role: 'authenticated' },
          { route: 'getSessions', role: 'authenticated' },
          { route: 'revokeSession', role: 'authenticated' },
        ],
        users: [internals.user, internals.otherUser],
      });
    });

    afterAll(stopAllServers);

    it('GET /auth/sessions requires authentication', async () => {
      const res = await createAuthRequest().get('/sessions');
      expect([401, 403]).toContain(res.status);
    });

    it('lists the active sessions and flags the current one with metadata', async () => {
      const login1 = await loginUser();
      const login2 = await loginUser();
      expect(login1.status).toBe(200);
      expect(login2.status).toBe(200);

      const currentSessionId = sessionIdFromToken(login1.body.jwt);

      const res = await createAuthRequest(login1.body.jwt).get('/sessions');

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThanOrEqual(2);

      const current = res.body.data.find((s: { id: string }) => s.id === currentSessionId);
      expect(current).toBeDefined();
      expect(current.current).toBe(true);
      expect(typeof current.loginAt).toBe('string');
      expect(current.deviceName).toBe('Chrome on macOS');
      expect(current).not.toHaveProperty('userId');

      for (const session of res.body.data) {
        expect(session).not.toHaveProperty('ip');
      }

      const [storedSession] = await queryDb<Array<{ metadata?: Record<string, unknown> }>>(
        ctx.server,
        'admin::session',
        'findMany',
        {
          where: { sessionId: currentSessionId, origin: 'users-permissions', status: 'active' },
        }
      );
      expect(storedSession?.metadata).toBeDefined();
      expect(storedSession.metadata).not.toHaveProperty('ip');

      // Clean up sessions created here.
      await deleteUsersPermissionsSessions();
    });

    it('revokes a specific session and prevents its refresh token from rotating', async () => {
      const login1 = await loginUser();
      const login2 = await loginUser();
      const targetSessionId = sessionIdFromToken(login2.body.jwt);

      const revokeRes = await createAuthRequest(login1.body.jwt).delete(
        `/sessions/${targetSessionId}`
      );
      expect(revokeRes.status).toBe(200);

      // The revoked session's refresh token can no longer be rotated.
      const refreshRes = await createAuthRequest().post('/refresh', {
        body: { refreshToken: login2.body.refreshToken },
      });
      expect(refreshRes.status).toBe(401);

      // Listing now only shows the surviving session.
      const list = await createAuthRequest(login1.body.jwt).get('/sessions');
      expect(list.body.data.some((s: { id: string }) => s.id === targetSessionId)).toBe(false);

      await deleteUsersPermissionsSessions();
    });

    it('returns 404 when revoking an unknown session id', async () => {
      const login1 = await loginUser();

      const res = await createAuthRequest(login1.body.jwt).delete('/sessions/unknown-session-id');
      expect(res.status).toBe(404);

      await deleteUsersPermissionsSessions();
    });

    it('logout revokes only the current session by default', async () => {
      const login1 = await loginUser();
      const login2 = await loginUser();
      const session1 = sessionIdFromToken(login1.body.jwt);
      const session2 = sessionIdFromToken(login2.body.jwt);

      const res = await createAuthRequest(login1.body.jwt).post('/logout', {
        body: { refreshToken: login1.body.refreshToken },
      });
      expect(res.status).toBe(200);

      // The other session survives and is still listed.
      const list = await createAuthRequest(login2.body.jwt).get('/sessions');
      const ids = list.body.data.map((s: { id: string }) => s.id);
      expect(ids).toContain(session2);
      expect(ids).not.toContain(session1);

      // The logged-out refresh token can no longer rotate, the other one still can.
      const refreshOld = await createAuthRequest().post('/refresh', {
        body: { refreshToken: login1.body.refreshToken },
      });
      expect(refreshOld.status).toBe(401);

      const refreshOther = await createAuthRequest().post('/refresh', {
        body: { refreshToken: login2.body.refreshToken },
      });
      expect(refreshOther.status).toBe(200);

      await deleteUsersPermissionsSessions();
    });

    it('logout with scope "all" revokes every session of the user', async () => {
      const login1 = await loginUser();
      const login2 = await loginUser();

      const res = await createAuthRequest(login1.body.jwt).post('/logout', {
        body: { scope: 'all' },
      });
      expect(res.status).toBe(200);

      const refresh1 = await createAuthRequest().post('/refresh', {
        body: { refreshToken: login1.body.refreshToken },
      });
      const refresh2 = await createAuthRequest().post('/refresh', {
        body: { refreshToken: login2.body.refreshToken },
      });
      expect(refresh1.status).toBe(401);
      expect(refresh2.status).toBe(401);

      await deleteUsersPermissionsSessions();
    });

    it('logout with scope "all" does not revoke another user\'s sessions', async () => {
      const login1 = await loginUser();
      const login2 = await loginUser();
      const otherLogin = await loginUser(internals.otherUser);

      const res = await createAuthRequest(login1.body.jwt).post('/logout', {
        body: { scope: 'all' },
      });
      expect(res.status).toBe(200);

      const refresh1 = await createAuthRequest().post('/refresh', {
        body: { refreshToken: login1.body.refreshToken },
      });
      const refresh2 = await createAuthRequest().post('/refresh', {
        body: { refreshToken: login2.body.refreshToken },
      });
      expect(refresh1.status).toBe(401);
      expect(refresh2.status).toBe(401);

      const refreshOther = await createAuthRequest().post('/refresh', {
        body: { refreshToken: otherLogin.body.refreshToken },
      });
      expect(refreshOther.status).toBe(200);

      await deleteUsersPermissionsSessions();
    });

    it('cannot revoke a session that belongs to another user', async () => {
      const login1 = await loginUser();
      const otherLogin = await loginUser(internals.otherUser);
      const otherSessionId = sessionIdFromToken(otherLogin.body.jwt);

      const res = await createAuthRequest(login1.body.jwt).delete(`/sessions/${otherSessionId}`);
      expect(res.status).toBe(404);

      // The other user's session is still valid (its refresh token can rotate).
      const refreshRes = await createAuthRequest().post('/refresh', {
        body: { refreshToken: otherLogin.body.refreshToken },
      });
      expect(refreshRes.status).toBe(200);

      await deleteUsersPermissionsSessions();
    });
  });

  describe('legacy mode', () => {
    beforeAll(async () => {
      await startStrapiInstance({
        name: 'up-auth-sessions-legacy',
        jwtManagement: 'legacy-support',
        enableRoutes: [{ route: 'getSessions', role: 'authenticated' }],
        users: [internals.user],
      });
    });

    afterAll(stopAllServers);

    it('GET /auth/sessions returns 404 when not in refresh mode', async () => {
      const login = await loginUser();
      expect(login.status).toBe(200);

      const res = await createAuthRequest(login.body.jwt).get('/sessions');
      expect(res.status).toBe(404);
    });
  });
});
