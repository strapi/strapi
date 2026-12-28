import type { UID } from '@strapi/types';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { queryDb, seed, stopAllServers } from '@strapi/tests-shared';

import { getAdminSecret, getCookie, REFRESH_COOKIE, superAdminLoginInfo } from './utils/sessions';
import { createClient, setupApp, type Client, type TestApp } from '../../helpers';

const SESSION_UID: UID.ContentType = 'admin::session';
const USER_UID: UID.ContentType = 'admin::user';
const cookieName = REFRESH_COOKIE;

interface StoredSession {
  sessionId: string;
  metadata?: Record<string, unknown> | null;
}

interface ListedSession {
  id: string;
  deviceId: string;
  deviceName?: string;
  loginAt: string;
  lastActiveAt: string;
  current: boolean;
}

describe('Admin Sessions Management (Active Devices)', () => {
  let ctx: TestApp;
  let rq: Client;
  let secret: string;

  beforeAll(async () => {
    ctx = await setupApp({ name: 'admin-sessions-management' });
    rq = createClient(ctx.server);
    secret = await getAdminSecret(ctx.server);
  });

  afterAll(stopAllServers);

  afterEach(async () => {
    if (ctx) {
      await queryDb(ctx.server, SESSION_UID, 'deleteMany', {});
      await queryDb(ctx.server, USER_UID, 'deleteMany', {
        where: { email: { $startsWith: 'other-admin-' } },
      });
    }
  });

  /**
   * Logs in over HTTP (so metadata like loginAt/deviceName is captured), then exchanges the
   * refresh cookie for an access token. Returns the access token + the active sessionId.
   */
  const CHROME_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

  const loginAndExchange = async (
    deviceId: string,
    creds: { email: string; password: string } = superAdminLoginInfo
  ): Promise<{ accessToken: string; sessionId: string; userId: string }> => {
    const loginRes = await rq.post('/admin/login', {
      body: { ...creds, deviceId },
      headers: { 'User-Agent': CHROME_UA },
    });
    expect(loginRes.status).toBe(200);

    const cookiePair = getCookie(loginRes, cookieName)!.split(';')[0];
    const tokenRes = await rq.post('/admin/access-token', {
      headers: { Cookie: cookiePair },
    });
    expect(tokenRes.status).toBe(200);

    const accessToken = tokenRes.body?.data?.token as string;
    const decoded = jwt.verify(accessToken, secret) as { userId: string; sessionId: string };

    return { accessToken, sessionId: decoded.sessionId, userId: String(decoded.userId) };
  };

  /** A second admin, without roles. */
  const createOtherAdmin = async (email: string, password: string) => {
    const { adminUsers } = await seed(ctx.server, {
      adminUsers: [{ firstname: 'Other', lastname: 'Admin', email, password, roles: [] }],
    });
    return adminUsers[0];
  };

  const deviceA = '11111111-1111-4111-8111-111111111111';
  const deviceB = '22222222-2222-4222-8222-222222222222';
  const deviceC = '33333333-3333-4333-8333-333333333333';

  describe('GET /admin/users/me/sessions', () => {
    it('requires authentication', async () => {
      const res = await rq.get('/admin/users/me/sessions');
      expect(res.status).toBe(401);
    });

    it('lists active sessions and flags the current one with metadata', async () => {
      const { accessToken } = await loginAndExchange(deviceA);
      // A second device, not exchanged, stays active too.
      const loginB = await rq.post('/admin/login', {
        body: { ...superAdminLoginInfo, deviceId: deviceB },
      });
      expect(loginB.status).toBe(200);

      const res = await rq.get('/admin/users/me/sessions', { token: accessToken });

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(2);

      const sessions: ListedSession[] = res.body.data;
      const current = sessions.find((s) => s.current === true);
      const other = sessions.find((s) => s.current === false);

      expect(current).toBeDefined();
      expect(other).toBeDefined();

      // The list never leaks tokens or the userId.
      expect(current).not.toHaveProperty('userId');
      expect(current).not.toHaveProperty('token');

      // Metadata captured at HTTP login.
      expect(typeof current!.id).toBe('string');
      expect(current!.deviceId).toBe(deviceA);
      expect(typeof current!.loginAt).toBe('string');
      expect(typeof current!.lastActiveAt).toBe('string');
      // Device name is derived from the User-Agent sent at login and carried through rotation.
      expect(current!.deviceName).toBe('Chrome on macOS');
      expect(other!.deviceId).toBe(deviceB);

      for (const session of sessions) {
        expect(session).not.toHaveProperty('ip');
      }

      const [storedSession] = await queryDb<StoredSession[]>(ctx.server, SESSION_UID, 'findMany', {
        where: { deviceId: deviceA, status: 'active' },
      });
      expect(storedSession?.metadata).toBeInstanceOf(Object);
      expect(storedSession.metadata).not.toHaveProperty('ip');
    });
  });

  describe('DELETE /admin/users/me/sessions/:sessionId', () => {
    it('revokes a specific (non-current) session', async () => {
      const { accessToken } = await loginAndExchange(deviceA);
      const loginB = await rq.post('/admin/login', {
        body: { ...superAdminLoginInfo, deviceId: deviceB },
      });
      expect(loginB.status).toBe(200);

      const [sessionB] = await queryDb<StoredSession[]>(ctx.server, SESSION_UID, 'findMany', {
        where: { deviceId: deviceB, status: 'active' },
      });
      expect(sessionB).toBeDefined();

      const res = await rq.delete(`/admin/users/me/sessions/${sessionB.sessionId}`, {
        token: accessToken,
      });
      expect(res.status).toBe(200);

      const remaining = await queryDb<StoredSession[]>(ctx.server, SESSION_UID, 'findMany', {
        where: { deviceId: deviceB, status: 'active' },
      });
      expect(remaining).toHaveLength(0);

      // The current device is untouched.
      const list = await rq.get('/admin/users/me/sessions', { token: accessToken });
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0].deviceId).toBe(deviceA);
    });

    it('returns 404 for an unknown session id', async () => {
      const { accessToken } = await loginAndExchange(deviceA);

      const res = await rq.delete('/admin/users/me/sessions/does-not-exist', {
        token: accessToken,
      });
      expect(res.status).toBe(404);
    });

    it('cannot revoke a session that belongs to another user', async () => {
      const { accessToken } = await loginAndExchange(deviceA);

      // Create a second admin and open a session for them.
      const password = 'Password123';
      const other = await createOtherAdmin('other-admin-revoke-one@strapi.io', password);

      const otherLogin = await rq.post('/admin/login', {
        body: { email: other.email, password, deviceId: deviceC },
      });
      expect(otherLogin.status).toBe(200);

      const [otherSession] = await queryDb<StoredSession[]>(ctx.server, SESSION_UID, 'findMany', {
        where: { userId: String(other.id), status: 'active' },
      });
      expect(otherSession).toBeDefined();

      // Attempt to revoke the other user's session with our token.
      const res = await rq.delete(`/admin/users/me/sessions/${otherSession.sessionId}`, {
        token: accessToken,
      });
      expect(res.status).toBe(404);

      // The other user's session is still present.
      const stillThere = await queryDb<StoredSession | null>(ctx.server, SESSION_UID, 'findOne', {
        where: { sessionId: otherSession.sessionId },
      });
      expect(stillThere).not.toBeNull();
    });
  });

  describe('DELETE /admin/users/me/sessions (revoke all)', () => {
    it('revokes every session of the current user (global logout)', async () => {
      const { accessToken, userId } = await loginAndExchange(deviceA);
      const loginB = await rq.post('/admin/login', {
        body: { ...superAdminLoginInfo, deviceId: deviceB },
      });
      expect(loginB.status).toBe(200);
      const loginC = await rq.post('/admin/login', {
        body: { ...superAdminLoginInfo, deviceId: deviceC },
      });
      expect(loginC.status).toBe(200);

      const res = await rq.delete('/admin/users/me/sessions', { token: accessToken });
      expect(res.status).toBe(200);

      const sessions = await queryDb<StoredSession[]>(ctx.server, SESSION_UID, 'findMany', {
        where: { userId },
      });
      expect(sessions).toHaveLength(0);
    });

    it('keeps the current session when keepCurrent=true', async () => {
      const { accessToken, sessionId } = await loginAndExchange(deviceA);
      const loginB = await rq.post('/admin/login', {
        body: { ...superAdminLoginInfo, deviceId: deviceB },
      });
      expect(loginB.status).toBe(200);
      const loginC = await rq.post('/admin/login', {
        body: { ...superAdminLoginInfo, deviceId: deviceC },
      });
      expect(loginC.status).toBe(200);

      const res = await rq.delete('/admin/users/me/sessions', {
        token: accessToken,
        query: { keepCurrent: true },
      });
      expect(res.status).toBe(200);

      const list = await rq.get('/admin/users/me/sessions', { token: accessToken });
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0].id).toBe(sessionId);
      expect(list.body.data[0].current).toBe(true);
    });

    it('does not revoke sessions belonging to another user', async () => {
      const { accessToken, userId } = await loginAndExchange(deviceA);
      const loginB = await rq.post('/admin/login', {
        body: { ...superAdminLoginInfo, deviceId: deviceB },
      });
      expect(loginB.status).toBe(200);

      const password = 'Password123';
      const other = await createOtherAdmin('other-admin-revoke-all@strapi.io', password);

      const otherLogin = await rq.post('/admin/login', {
        body: { email: other.email, password, deviceId: deviceC },
      });
      expect(otherLogin.status).toBe(200);

      const cookiePair = getCookie(otherLogin, cookieName)!.split(';')[0];
      const otherTokenRes = await rq.post('/admin/access-token', {
        headers: { Cookie: cookiePair },
      });
      expect(otherTokenRes.status).toBe(200);
      const otherAccessToken = otherTokenRes.body?.data?.token as string;

      const res = await rq.delete('/admin/users/me/sessions', { token: accessToken });
      expect(res.status).toBe(200);

      const actorSessions = await queryDb<StoredSession[]>(ctx.server, SESSION_UID, 'findMany', {
        where: { userId },
      });
      expect(actorSessions).toHaveLength(0);

      const otherSessions = await queryDb<StoredSession[]>(ctx.server, SESSION_UID, 'findMany', {
        where: { userId: String(other.id), status: 'active' },
      });
      expect(otherSessions).toHaveLength(1);

      const list = await rq.get('/admin/users/me/sessions', { token: otherAccessToken });
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(1);
    });
  });
});
