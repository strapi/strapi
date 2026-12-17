import path from 'node:path';

import type { UID } from '@strapi/types';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { getAdminSecret } from './utils/sessions';
import { setupApp, type TestApp } from '../../helpers';

const contentTypeUID: UID.ContentType = 'admin::session';

interface StoredSession {
  userId: string;
  sessionId: string;
  deviceId: string | null;
  origin: string;
  status: string;
  childId: string | null;
  familyId: string | null;
  expiresAt: string;
  absoluteExpiresAt: string | null;
}

interface RefreshTokenResult {
  token: string;
  sessionId: string;
  familyId: string;
  absoluteExpiresAt: string;
}

/** What `generateAccessToken` and `rotateRefreshToken` return: a token, or an error. */
interface TokenResult {
  token?: string;
  sessionId?: string;
  error?: string;
}

interface ValidationResult {
  isValid: boolean;
  userId?: string;
  sessionId?: string;
}

describe('SessionManager API Integration', () => {
  let ctx: TestApp;
  let secret: string;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'session-manager',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/session-manager.js'));
      },
    });
    secret = await getAdminSecret(ctx.server);
  });

  afterAll(stopAllServers);

  const runScript = <T>(action: string, args?: unknown) =>
    runInServer<T>(ctx.server, 'session-manager', action, args);

  /** `strapi.sessionManager(origin)`, called in the server. */
  const sessionManager = (origin: string) => {
    const call = <T>(method: string, ...args: unknown[]) =>
      runScript<T>('call', { origin, method, args });

    return {
      generateRefreshToken: (userId: string, deviceId: string) =>
        call<RefreshTokenResult>('generateRefreshToken', userId, deviceId),
      validateRefreshToken: (token: string) =>
        call<ValidationResult>('validateRefreshToken', token),
      generateAccessToken: (token: string) => call<TokenResult>('generateAccessToken', token),
      rotateRefreshToken: (token: string) => call<TokenResult>('rotateRefreshToken', token),
      findSession: (sessionId: string) =>
        call<(StoredSession & { familyId: string }) | null>('findSession', sessionId),
      invalidateFamily: (userId: string, familyId: string) =>
        call<void>('invalidateFamily', userId, familyId),
      invalidateOtherFamilies: (userId: string, keepFamilyId: string) =>
        call<void>('invalidateOtherFamilies', userId, keepFamilyId),
    };
  };

  const findSession = (sessionId: string) =>
    queryDb<StoredSession | null>(ctx.server, contentTypeUID, 'findOne', { where: { sessionId } });

  const findSessions = (where: Record<string, unknown>) =>
    queryDb<StoredSession[]>(ctx.server, contentTypeUID, 'findMany', { where });

  const updateSession = (sessionId: string, data: Record<string, unknown>) =>
    queryDb(ctx.server, contentTypeUID, 'update', { where: { sessionId }, data });

  const deleteSession = (sessionId: string) =>
    queryDb(ctx.server, contentTypeUID, 'delete', { where: { sessionId } });

  describe('SessionManager Service Integration', () => {
    const testUserId = 'test-user-123';
    const testDeviceId = 'test-device-456';
    const testOrigin = 'admin';

    afterEach(async () => {
      await queryDb(ctx.server, contentTypeUID, 'deleteMany', {
        where: { userId: testUserId },
      });
    });

    describe('strapi.sessionManager access', () => {
      it('should be accessible via strapi.sessionManager', async () => {
        const typeOf = (args?: { origin?: string; member?: string }) =>
          runScript<string>('typeOf', args);

        expect(await typeOf()).not.toBe('undefined');
        expect(await typeOf({ member: 'generateSessionId' })).toBe('function');
        expect(await typeOf({ member: 'defineOrigin' })).toBe('function');
        expect(await typeOf({ member: 'hasOrigin' })).toBe('function');
        expect(await typeOf({ origin: 'admin' })).toBe('object');
        expect(await typeOf({ origin: 'admin', member: 'generateRefreshToken' })).toBe('function');
        expect(await typeOf({ origin: 'admin', member: 'validateRefreshToken' })).toBe('function');
        expect(await typeOf({ origin: 'admin', member: 'generateAccessToken' })).toBe('function');
        expect(await typeOf({ origin: 'admin', member: 'rotateRefreshToken' })).toBe('function');
        expect(await typeOf({ origin: 'admin', member: 'invalidateRefreshToken' })).toBe(
          'function'
        );
        expect(await typeOf({ origin: 'admin', member: 'isSessionActive' })).toBe('function');
      });
    });

    describe('generateRefreshToken', () => {
      it('should create a session in the database', async () => {
        const result = await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);

        expect(result).toMatchObject({
          token: expect.any(String),
          sessionId: expect.any(String),
        });

        // Verify session was created in database
        const session = await findSession(result.sessionId);

        expect(session).toMatchObject({
          userId: testUserId,
          sessionId: result.sessionId,
          deviceId: testDeviceId,
          origin: testOrigin,
          expiresAt: expect.any(String),
        });
      });

      it('should generate a valid JWT token', async () => {
        const result = await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);

        expect(result.token).toBeTruthy();
        expect(typeof result.token).toBe('string');
      });

      it('should include correct claims in the JWT and match DB/sessionId', async () => {
        const result = await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);

        const decoded = jwt.verify(result.token, secret, { algorithms: ['HS256'] }) as {
          userId: string;
          sessionId: string;
          type: string;
          iat: number;
          exp: number;
        };

        expect(decoded.userId).toBe(testUserId);
        expect(decoded.sessionId).toBe(result.sessionId);
        expect(decoded.type).toBe('refresh');

        const session = await findSession(result.sessionId);
        expect(session?.sessionId).toBe(result.sessionId);
      });

      it('should clean up families past absolute expiration before creating new ones', async () => {
        const expiredSessionId = 'expired-session-absolute-123';
        await queryDb(ctx.server, contentTypeUID, 'create', {
          data: {
            userId: testUserId,
            sessionId: expiredSessionId,
            deviceId: 'old-device',
            origin: testOrigin,
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
            absoluteExpiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
          },
        });

        // Trigger cleanup by performing enough calls to reach the threshold
        const threshold = await runScript<number>('cleanupThreshold');
        for (let i = 0; i < threshold; i += 1) {
          await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);
        }

        const after = await findSession(expiredSessionId);
        expect(after).toBeNull();
      });

      it('should clean up all families with absolute expiration in the past', async () => {
        const expiredIds = ['fam-exp-1', 'fam-exp-2', 'fam-exp-3'];
        await Promise.all(
          expiredIds.map((id) =>
            queryDb(ctx.server, contentTypeUID, 'create', {
              data: {
                userId: testUserId,
                sessionId: id,
                deviceId: 'old-device',
                origin: testOrigin,
                expiresAt: new Date(Date.now() + 60 * 60 * 1000),
                absoluteExpiresAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
              },
            })
          )
        );

        // Trigger cleanup by performing enough calls to reach the threshold
        const threshold = await runScript<number>('cleanupThreshold');
        for (let i = 0; i < threshold; i += 1) {
          await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);
        }

        const remaining = await findSessions({
          userId: testUserId,
          absoluteExpiresAt: { $lt: new Date() },
        });
        expect(remaining).toHaveLength(0);
      });

      it('should allow multiple active sessions for different devices', async () => {
        const device1 = 'device-1';
        const device2 = 'device-2';

        const result1 = await sessionManager('admin').generateRefreshToken(testUserId, device1);
        const result2 = await sessionManager('admin').generateRefreshToken(testUserId, device2);

        expect(result1.sessionId).not.toBe(result2.sessionId);

        const sessions = await findSessions({ userId: testUserId });

        expect(sessions).toHaveLength(2);
        expect(sessions.map((s) => s.deviceId)).toEqual(expect.arrayContaining([device1, device2]));
      });

      it('should allow multiple active sessions for different origins', async () => {
        const origin1 = 'admin';
        const origin2 = 'users-permissions';

        const result1 = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );
        const result2 = await sessionManager('users-permissions').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        expect(result1.sessionId).not.toBe(result2.sessionId);

        const sessions = await findSessions({ userId: testUserId });

        expect(sessions).toHaveLength(2);
        expect(sessions.map((s) => s.origin)).toEqual(expect.arrayContaining([origin1, origin2]));
      });

      it('should set refresh idle expiration (default 14 days) for refresh family', async () => {
        const startTime = Date.now();
        const result = await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);

        const session = await findSession(result.sessionId);

        const expectedExpiration = startTime + 14 * 24 * 60 * 60 * 1000;
        const actualExpiration = new Date(session!.expiresAt).getTime();

        expect(Math.abs(actualExpiration - expectedExpiration)).toBeLessThan(1_000);
      });

      it.skip('should have JWT exp aligned with idle lifespan and match DB expiresAt', async () => {
        const startTimeSec = Math.floor(Date.now() / 1000);
        const result = await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);

        const decoded = jwt.verify(result.token, secret, { algorithms: ['HS256'] }) as {
          iat: number;
          exp: number;
        };

        const ttlSeconds = 7 * 24 * 60 * 60;
        expect(Math.abs(decoded.exp - decoded.iat - ttlSeconds)).toBeLessThan(2);

        const session = await findSession(result.sessionId);
        const expMs = decoded.exp * 1000;
        const dbExpiresMs = new Date(session!.expiresAt).getTime();
        expect(Math.abs(expMs - dbExpiresMs)).toBeLessThan(1_000);
        expect(decoded.iat).toBeGreaterThanOrEqual(startTimeSec - 2);
      });
    });

    describe('generateSessionId', () => {
      it('should generate unique session IDs', async () => {
        const sessionId1 = await runScript<string>('generateSessionId');
        const sessionId2 = await runScript<string>('generateSessionId');

        expect(sessionId1).toBeTruthy();
        expect(sessionId2).toBeTruthy();
        expect(sessionId1).not.toBe(sessionId2);
        expect(typeof sessionId1).toBe('string');
        expect(typeof sessionId2).toBe('string');
      });

      it('should generate a 32-character lowercase hex session ID', async () => {
        const sessionId = await runScript<string>('generateSessionId');
        expect(sessionId).toMatch(/^[a-f0-9]{32}$/);
      });
    });

    describe('validateRefreshToken', () => {
      it('should validate a valid refresh token', async () => {
        const tokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        const validationResult = await sessionManager('admin').validateRefreshToken(
          tokenResult.token
        );

        expect(validationResult).toEqual({
          isValid: true,
          userId: testUserId,
          sessionId: tokenResult.sessionId,
        });

        const session = await findSession(tokenResult.sessionId);

        expect(session).toBeTruthy();
        expect(session!.userId).toBe(testUserId);
      });

      it('should reject malformed tokens', async () => {
        const result = await sessionManager('admin').validateRefreshToken('invalid-jwt-token');

        expect(result).toEqual({
          isValid: false,
        });
      });

      it('should reject token when session not found in database', async () => {
        const tokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        await deleteSession(tokenResult.sessionId);

        const result = await sessionManager('admin').validateRefreshToken(tokenResult.token);

        expect(result).toEqual({
          isValid: false,
        });
      });

      it('should reject expired session', async () => {
        const tokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        // Update the session to be expired
        const pastDate = new Date(Date.now() - 60 * 60 * 1000); // Expired 1 hour ago

        await updateSession(tokenResult.sessionId, { expiresAt: pastDate });

        const updatedSession = await findSession(tokenResult.sessionId);
        expect(new Date(updatedSession!.expiresAt)).toEqual(pastDate);

        const result = await sessionManager('admin').validateRefreshToken(tokenResult.token);

        expect(result).toEqual({
          isValid: false,
        });
      });

      it('should reject token when user ID mismatch', async () => {
        // Generate token for one user
        const tokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        // Manually modify session in database to have different user
        await updateSession(tokenResult.sessionId, { userId: 'different-user-id' });

        const result = await sessionManager('admin').validateRefreshToken(tokenResult.token);

        expect(result).toEqual({
          isValid: false,
        });
      });
    });

    describe('generateAccessToken', () => {
      it('should reject an already rotated refresh token on reuse', async () => {
        const { token: parentToken } = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        // First rotation
        const r1 = await sessionManager('admin').rotateRefreshToken(parentToken);
        expect('token' in r1).toBe(true);
        if ('token' in r1) {
          // Second rotation with the same parent should be rejected.
          const r2 = await sessionManager('admin').rotateRefreshToken(parentToken);
          expect(r2).toEqual({ error: 'invalid_refresh_token' });
        }
      });

      it('should generate access token for valid refresh token', async () => {
        const refreshTokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        const accessTokenResult = await sessionManager('admin').generateAccessToken(
          refreshTokenResult.token
        );

        expect(accessTokenResult).toHaveProperty('token');
        expect(accessTokenResult).not.toHaveProperty('error');
        expect(typeof accessTokenResult.token).toBe('string');
      });

      it('should generate access token with correct JWT payload', async () => {
        const refreshTokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        const accessTokenResult = await sessionManager('admin').generateAccessToken(
          refreshTokenResult.token
        );

        expect(accessTokenResult).toHaveProperty('token');

        // Verify the JWT payload structure
        const decodedPayload = jwt.verify(accessTokenResult.token!, secret);

        expect(decodedPayload).toMatchObject({
          userId: testUserId,
          sessionId: refreshTokenResult.sessionId,
          type: 'access',
          exp: expect.any(Number),
          iat: expect.any(Number),
        });
      });

      it('should return error for invalid refresh token', async () => {
        const result = await sessionManager('admin').generateAccessToken('invalid-jwt-token');

        expect(result).toEqual({
          error: 'invalid_refresh_token',
        });
      });

      it('should return error for expired refresh token', async () => {
        const refreshTokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        // Update the session to be expired
        await updateSession(refreshTokenResult.sessionId, {
          expiresAt: new Date(Date.now() - 60 * 60 * 1000), // 1 hour ago
        });

        const result = await sessionManager('admin').generateAccessToken(refreshTokenResult.token);

        expect(result).toEqual({
          error: 'invalid_refresh_token',
        });
      });

      it('should return error when refresh token session not found', async () => {
        const refreshTokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        // Delete the session from database
        await deleteSession(refreshTokenResult.sessionId);

        const result = await sessionManager('admin').generateAccessToken(refreshTokenResult.token);

        expect(result).toEqual({
          error: 'invalid_refresh_token',
        });
      });

      it('should return error for access token passed as refresh token', async () => {
        // First generate a refresh token and then an access token
        const refreshTokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        const accessTokenResult = await sessionManager('admin').generateAccessToken(
          refreshTokenResult.token
        );

        // Ensure we got a token, not an error
        expect(accessTokenResult).toHaveProperty('token');

        // Try to use the access token to generate another access token (should fail)
        const result = await sessionManager('admin').generateAccessToken(accessTokenResult.token!);

        expect(result).toEqual({
          error: 'invalid_refresh_token',
        });
      });

      it('should return error when user ID mismatch in session', async () => {
        const refreshTokenResult = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        // Manually modify session in database to have different user
        await updateSession(refreshTokenResult.sessionId, { userId: 'different-user-id' });

        const result = await sessionManager('admin').generateAccessToken(refreshTokenResult.token);

        expect(result).toEqual({
          error: 'invalid_refresh_token',
        });
      });

      it('should work with multiple valid refresh tokens', async () => {
        const refreshToken1 = await sessionManager('admin').generateRefreshToken(
          testUserId,
          'device-1'
        );
        const refreshToken2 = await sessionManager('admin').generateRefreshToken(
          testUserId,
          'device-2'
        );

        const accessToken1 = await sessionManager('admin').generateAccessToken(refreshToken1.token);
        const accessToken2 = await sessionManager('admin').generateAccessToken(refreshToken2.token);

        expect(accessToken1).toHaveProperty('token');
        expect(accessToken2).toHaveProperty('token');
        expect(accessToken1.token).not.toBe(accessToken2.token);
      });
    });

    describe('rotateRefreshToken', () => {
      it('enforces idle window (returns idle_window_elapsed)', async () => {
        const r = await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);

        // Make createdAt older than idleRefreshTokenLifespan (14d) by 1 minute
        const past = new Date(Date.now() - (14 * 24 * 60 * 60 * 1000 + 60 * 1000));
        await updateSession(r.sessionId, { createdAt: past });

        const rotation = await sessionManager('admin').rotateRefreshToken(r.token);
        expect(rotation).toEqual({ error: 'idle_window_elapsed' });
      });

      it('enforces max family window (returns max_window_elapsed)', async () => {
        const r = await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);

        // Force absoluteExpiresAt in the past
        await updateSession(r.sessionId, { absoluteExpiresAt: new Date(Date.now() - 1000) });

        const rotation = await sessionManager('admin').rotateRefreshToken(r.token);
        expect(rotation).toEqual({ error: 'max_window_elapsed' });
      });

      it('marks parent as rotated and sets childId', async () => {
        const r = await sessionManager('admin').generateRefreshToken(testUserId, testDeviceId);

        const rotation = await sessionManager('admin').rotateRefreshToken(r.token);
        expect('token' in rotation).toBe(true);
        if ('token' in rotation) {
          const parent = await findSession(r.sessionId);
          expect(parent?.status).toBe('rotated');
          expect(parent?.childId).toBe(rotation.sessionId);
        }
      });
    });

    describe('multiple sessions with same device and origin', () => {
      it('should allow multiple active sessions with same deviceId and same origin', async () => {
        const result1 = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );
        const result2 = await sessionManager('admin').generateRefreshToken(
          testUserId,
          testDeviceId
        );

        expect(result1.sessionId).not.toBe(result2.sessionId);

        const sessions = await findSessions({ userId: testUserId });

        expect(sessions).toHaveLength(2);
        expect(sessions.every((s) => s.deviceId === testDeviceId && s.origin === testOrigin)).toBe(
          true
        );
      });
    });

    describe('login families', () => {
      const otherUserId = 'test-user-other';

      afterEach(async () => {
        await queryDb(ctx.server, contentTypeUID, 'deleteMany', {
          where: { userId: otherUserId },
        });
      });

      /** A login rotated once: its rotated root and its active child share the family. */
      const rotatedLogin = async (deviceId: string) => {
        const root = await sessionManager('admin').generateRefreshToken(testUserId, deviceId);
        const child = await sessionManager('admin').rotateRefreshToken(root.token);
        if (!child.sessionId) {
          throw new Error('rotation failed');
        }
        return { familyId: root.familyId, ids: [root.sessionId, child.sessionId] };
      };

      const remainingIds = async () =>
        (await findSessions({ userId: testUserId })).map((s) => s.sessionId).sort();

      it('a login starts a family that every rotation keeps', async () => {
        const login = await rotatedLogin(testDeviceId);

        const rows = await findSessions({ userId: testUserId });
        expect(rows.map((r) => r.familyId)).toEqual([login.familyId, login.familyId]);
        await expect(sessionManager('admin').findSession(login.ids[0])).resolves.toMatchObject({
          familyId: login.familyId,
          status: 'rotated',
        });
      });

      it('invalidateOtherFamilies keeps one family, rotated rows included, and nothing else', async () => {
        const kept = await rotatedLogin('device-kept');
        // Same client device id as the kept login: the device id decides nothing
        await rotatedLogin('device-kept');
        await rotatedLogin('device-other');
        // A row from before families existed, of the same user
        const legacy = await sessionManager('admin').generateRefreshToken(testUserId, 'legacy');
        await updateSession(legacy.sessionId, { familyId: null });
        // Another user and another origin are never touched
        const foreign = await sessionManager('admin').generateRefreshToken(otherUserId, 'x');
        const otherOrigin = await sessionManager('users-permissions').generateRefreshToken(
          testUserId,
          'device-kept'
        );

        await sessionManager('admin').invalidateOtherFamilies(testUserId, kept.familyId);

        expect(await remainingIds()).toEqual([...kept.ids, otherOrigin.sessionId].sort());
        expect(await findSession(foreign.sessionId)).not.toBeNull();
      });

      it('invalidateOtherFamilies keeps a family that began before families existed', async () => {
        const legacy = await sessionManager('admin').generateRefreshToken(testUserId, 'legacy');
        await updateSession(legacy.sessionId, { familyId: null });
        const child = await sessionManager('admin').rotateRefreshToken(legacy.token);
        await rotatedLogin('device-other');

        const kept = await sessionManager('admin').findSession(legacy.sessionId);
        expect(kept?.familyId).toBe(legacy.sessionId);
        await sessionManager('admin').invalidateOtherFamilies(testUserId, kept!.familyId);

        expect(await remainingIds()).toEqual([legacy.sessionId, child.sessionId!].sort());
      });

      it('invalidateFamily signs one login out, rotated rows included', async () => {
        const gone = await rotatedLogin('device-a');
        const stays = await rotatedLogin('device-a');

        await sessionManager('admin').invalidateFamily(testUserId, gone.familyId);

        expect(await remainingIds()).toEqual([...stays.ids].sort());
      });
    });
  });
});
