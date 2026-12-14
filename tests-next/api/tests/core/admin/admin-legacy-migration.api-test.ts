import type { Data } from '@strapi/types';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryDb, stopAllServers } from '@strapi/tests-shared';

import { request, setupApp, type TestApp } from '../../helpers';

import { getAdminSecret, superAdminLoginInfo as loginInfo } from './utils/sessions';

describe('Legacy Token Migration on Version Update', () => {
  let ctx: TestApp;
  let secret: string;
  let superAdminId: Data.ID;

  const getMe = (token: string) => request(ctx.server, '/admin/users/me', { token });

  beforeAll(async () => {
    ctx = await setupApp({ name: 'admin-legacy-migration' });
    superAdminId = ctx.seeded.adminUsers[0].id;

    secret = await getAdminSecret(ctx.server);
  });

  afterAll(stopAllServers);

  const createLegacyToken = (payload: Record<string, unknown> = {}): string => {
    const defaultPayload = {
      userId: superAdminId,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600, // 1 hour
      ...payload,
    };
    return jwt.sign(defaultPayload, secret);
  };

  describe('Legacy JWT rejection', () => {
    it('should reject old-format JWT tokens without type field', async () => {
      const legacyToken = createLegacyToken(); // No 'type' field

      const res = await getMe(legacyToken);
      expect(res.status).toBe(401);
    });

    it('should reject tokens with invalid type field', async () => {
      const invalidToken = createLegacyToken({ type: 'legacy' });

      const res = await getMe(invalidToken);
      expect(res.status).toBe(401);
    });

    it('should reject tokens with wrong type (refresh used as access)', async () => {
      const refreshTypeToken = createLegacyToken({ type: 'refresh' });

      const res = await getMe(refreshTypeToken);
      expect(res.status).toBe(401);
    });

    it('should reject malformed tokens', async () => {
      const malformedToken = 'invalid.jwt.token';

      const res = await getMe(malformedToken);
      expect(res.status).toBe(401);
    });
  });

  describe('Simulated post-upgrade authentication flow', () => {
    it('should force re-authentication after upgrade simulation', async () => {
      // Simulate legacy token stored in client
      const legacyToken = createLegacyToken({ userId: superAdminId });

      // Legacy token should be rejected
      const legacyRes = await getMe(legacyToken);
      expect(legacyRes.status).toBe(401);

      // Fresh login should work with new session system
      const loginRes = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: loginInfo,
      });

      expect(loginRes.status).toBe(200);
      expect(loginRes.body.data.token).toBeDefined(); // New access token
      expect(loginRes.headers.getSetCookie()).not.toHaveLength(0); // Refresh cookie

      // New token should work for API calls
      const newRes = await getMe(loginRes.body.data.accessToken);
      expect(newRes.status).toBe(200);
    });

    it('should maintain session persistence across requests', async () => {
      const loginRes = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: { ...loginInfo, rememberMe: true },
      });

      const accessToken = loginRes.body.data.accessToken;
      const cookieHeader = loginRes.headers.getSetCookie()[0];

      // Multiple API calls should work
      const res1 = await getMe(accessToken);
      const res2 = await request(ctx.server, '/admin/roles', { token: accessToken });

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);

      // Token exchange should work with refresh cookie
      const tokenRes = await request(ctx.server, '/admin/access-token', {
        method: 'POST',
        headers: { Cookie: cookieHeader },
      });

      expect(tokenRes.status).toBe(200);
      expect(tokenRes.body.data.token).toBeDefined();
    });
  });

  describe('Malformed tokens', () => {
    it('should handle expired legacy tokens gracefully', async () => {
      const expiredToken = createLegacyToken({
        exp: Math.floor(Date.now() / 1000) - 3600, // Expired 1 hour ago
      });

      const res = await getMe(expiredToken);
      expect(res.status).toBe(401);
    });

    it('should handle tokens with missing required fields', async () => {
      const incompleteToken = createLegacyToken({ userId: undefined });

      const res = await getMe(incompleteToken);
      expect(res.status).toBe(401);
    });

    it('should reject tokens signed with wrong secret', async () => {
      const wrongSecretToken = jwt.sign(
        { userId: superAdminId, type: 'access', exp: Math.floor(Date.now() / 1000) + 3600 },
        'wrong-secret'
      );

      const res = await getMe(wrongSecretToken);
      expect(res.status).toBe(401);
    });
  });

  describe('Session table validation', () => {
    it('should validate access tokens against active sessions', async () => {
      // Login and get tokens
      const loginRes = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: loginInfo,
      });
      const accessToken = loginRes.body.data.accessToken;

      // Decode to get sessionId
      const decoded = jwt.verify(accessToken, secret) as { sessionId: string };
      const sessionId = decoded.sessionId;

      // Verify session exists in database
      const session = await queryDb<{ status: string } | null>(
        ctx.server,
        'admin::session',
        'findOne',
        { where: { sessionId } }
      );
      expect(session).toBeTruthy();
      expect(session?.status).toBe('active');

      // Delete session from database
      await queryDb(ctx.server, 'admin::session', 'delete', { where: { sessionId } });

      // Access token should now be invalid
      const res = await getMe(accessToken);
      expect(res.status).toBe(401);
    });

    it('should reject tokens with non-existent sessionId', async () => {
      // Create valid JWT but with fake sessionId
      const fakeToken = jwt.sign(
        {
          userId: String(superAdminId),
          sessionId: 'non-existent-session-id',
          type: 'access',
        },
        secret,
        { expiresIn: '1h' }
      );

      const res = await getMe(fakeToken);
      expect(res.status).toBe(401);
    });
  });
});
