import crypto from 'node:crypto';

import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import {
  getCookie,
  REFRESH_COOKIE,
  scaffoldWarnSpy,
  superAdminLoginInfo,
  warnSpyOf,
} from './utils/sessions';
import { request, setupApp, type TestApp } from '../../helpers';

// Generate test RSA key pair
const generateRSAKeyPair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: {
      type: 'spki',
      format: 'pem',
    },
    privateKeyEncoding: {
      type: 'pkcs8',
      format: 'pem',
    },
  });
  return { publicKey, privateKey };
};

const { publicKey: testPublicKey, privateKey: testPrivateKey } = generateRSAKeyPair();

type DecodedToken = { header: jwt.JwtHeader; payload: jwt.JwtPayload } | null;

/**
 * A server with this admin config (`config/admin.js`). The generated app sets no
 * `admin.auth.sessions` lifespans, so a legacy `admin.auth.options.expiresIn` is the only one.
 */
const startStrapi = (name: string, adminConfig?: Record<string, unknown>) =>
  setupApp({
    name: `admin-jwt-${name}`,
    scaffold(app) {
      if (adminConfig) {
        scaffoldConfig(app, 'admin', adminConfig);
      }
      scaffoldWarnSpy(app);
    },
  });

/** Legacy admin.auth.options.expiresIn, without the new session lifespans. */
const legacyExpiresIn = (expiresIn: string) => ({ auth: { options: { expiresIn } } });

describe('Admin JWT Configuration API Tests', () => {
  let ctx: TestApp;

  afterEach(stopAllServers);

  describe('Default JWT Configuration', () => {
    beforeEach(async () => {
      ctx = await startStrapi('default');
    });

    test('Uses default HS256 algorithm when no configuration is provided', async () => {
      const res = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: superAdminLoginInfo,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.token).toBeDefined();

      // Decode the JWT to verify algorithm
      const token = res.body.data.token;
      const decoded = jwt.decode(token, { complete: true }) as DecodedToken;

      expect(decoded?.header.alg).toBe('HS256');
      expect(decoded?.header.typ).toBe('JWT');
    });
  });

  describe('Legacy admin.auth.options Configuration', () => {
    beforeEach(async () => {
      ctx = await startStrapi('legacy-options', {
        auth: {
          options: {
            algorithm: 'HS512',
            issuer: 'legacy-test-issuer',
            audience: 'legacy-test-audience',
          },
        },
      });
    });

    test('Uses legacy admin.auth.options configuration', async () => {
      const res = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: superAdminLoginInfo,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.token).toBeDefined();

      // Decode the JWT to verify configuration
      const token = res.body.data.token;
      const decoded = jwt.decode(token, { complete: true }) as DecodedToken;

      expect(decoded?.header.alg).toBe('HS512');
      expect(decoded?.payload.iss).toBe('legacy-test-issuer');
      expect(decoded?.payload.aud).toBe('legacy-test-audience');
    });
  });

  describe('New admin.auth.sessions.options Configuration', () => {
    beforeEach(async () => {
      ctx = await startStrapi('sessions-options', {
        auth: {
          sessions: {
            options: {
              algorithm: 'HS384',
              issuer: 'sessions-test-issuer',
              audience: 'sessions-test-audience',
              subject: 'sessions-test-subject',
            },
          },
        },
      });
    });

    test('Uses new admin.auth.sessions.options configuration', async () => {
      const res = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: superAdminLoginInfo,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.token).toBeDefined();

      // Decode the JWT to verify configuration
      const token = res.body.data.token;
      const decoded = jwt.decode(token, { complete: true }) as DecodedToken;

      expect(decoded?.header.alg).toBe('HS384');
      expect(decoded?.payload.iss).toBe('sessions-test-issuer');
      expect(decoded?.payload.aud).toBe('sessions-test-audience');
      expect(decoded?.payload.sub).toBe('sessions-test-subject');
    });
  });

  describe('Configuration Priority: sessions.options over auth.options', () => {
    beforeEach(async () => {
      ctx = await startStrapi('options-priority', {
        auth: {
          // Set legacy options
          options: {
            algorithm: 'HS256',
            issuer: 'legacy-issuer',
            audience: 'legacy-audience',
          },
          // Set new options (should take priority)
          sessions: {
            options: {
              algorithm: 'HS512',
              issuer: 'sessions-issuer',
              audience: 'sessions-audience',
              subject: 'sessions-subject',
            },
          },
        },
      });
    });

    test('sessions.options takes priority over legacy auth.options', async () => {
      const res = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: superAdminLoginInfo,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.token).toBeDefined();

      // Decode the JWT to verify sessions.options takes priority
      const token = res.body.data.token;
      const decoded = jwt.decode(token, { complete: true }) as DecodedToken;

      expect(decoded?.header.alg).toBe('HS512'); // From sessions.options
      expect(decoded?.payload.iss).toBe('sessions-issuer'); // From sessions.options
      expect(decoded?.payload.aud).toBe('sessions-audience'); // From sessions.options
      expect(decoded?.payload.sub).toBe('sessions-subject'); // From sessions.options
    });
  });

  describe('Asymmetric Algorithm Configuration (RS256)', () => {
    beforeEach(async () => {
      ctx = await startStrapi('rs256', {
        auth: {
          sessions: {
            options: {
              algorithm: 'RS256',
              privateKey: testPrivateKey,
              publicKey: testPublicKey,
              issuer: 'rsa-test-issuer',
              audience: 'rsa-test-audience',
            },
          },
        },
      });
    });

    test('Uses RS256 algorithm with RSA key pair', async () => {
      const res = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: superAdminLoginInfo,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.token).toBeDefined();

      // Decode the JWT to verify configuration
      const token = res.body.data.token;
      const decoded = jwt.decode(token, { complete: true }) as DecodedToken;

      expect(decoded?.header.alg).toBe('RS256');
      expect(decoded?.payload.iss).toBe('rsa-test-issuer');
      expect(decoded?.payload.aud).toBe('rsa-test-audience');

      // Verify the token can be verified with the public key
      const verified = jwt.verify(token, testPublicKey, {
        algorithms: ['RS256'],
        issuer: 'rsa-test-issuer',
        audience: 'rsa-test-audience',
      }) as jwt.JwtPayload;

      expect(verified).toBeDefined();
      expect(verified.type).toBe('access');
    });

    test('Access token can be used for authenticated requests', async () => {
      // First login to get token
      const loginRes = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: superAdminLoginInfo,
      });

      expect(loginRes.status).toBe(200);
      const token = loginRes.body.data.token;

      // Use token for authenticated request
      const authRes = await request(ctx.server, '/admin/users/me', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      expect(authRes.status).toBe(200);
      expect(authRes.body.data).toBeDefined();
    });
  });

  describe('Legacy expiresIn deprecation warning', () => {
    test('Logs deprecation warning when legacy admin.auth.options.expiresIn is used without new session config', async () => {
      ctx = await startStrapi('legacy-expires-in-warning', legacyExpiresIn('7d'));
      const warnSpy = await warnSpyOf(ctx.server);
      const deprecationMessage =
        'admin.auth.options.expiresIn is deprecated and will be removed in Strapi 6. Please configure admin.auth.sessions.maxRefreshTokenLifespan and admin.auth.sessions.maxSessionLifespan.';
      expect(warnSpy).toHaveBeenCalledWith(deprecationMessage);
    });
  });

  describe('Legacy expiresIn still applies to session lifespans', () => {
    test('Refresh token and cookie expiry use legacy admin.auth.options.expiresIn when new session config is not set', async () => {
      const cookieName = REFRESH_COOKIE;
      ctx = await startStrapi('legacy-expires-in-lifespans', legacyExpiresIn('2m'));

      const beforeLogin = Date.now();
      const res = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: { ...superAdminLoginInfo, rememberMe: true },
      });
      const afterLogin = Date.now();

      expect(res.status).toBe(200);
      expect(res.body.data.token).toBeDefined();

      const refreshCookie = getCookie(res, cookieName);
      expect(refreshCookie).toBeDefined();

      const expiresMatch = refreshCookie!.match(/expires=([^;]+)/i);
      expect(expiresMatch).not.toBeNull();
      const cookieExpiresAt = new Date(expiresMatch![1].trim()).getTime();
      const expectedLifespanMs = 2 * 60 * 1000;
      const toleranceMs = 10 * 1000;
      expect(cookieExpiresAt).toBeGreaterThanOrEqual(
        beforeLogin + expectedLifespanMs - toleranceMs
      );
      expect(cookieExpiresAt).toBeLessThanOrEqual(afterLogin + expectedLifespanMs + toleranceMs);
    });
  });

  describe('Mixed Configuration Scenarios', () => {
    beforeEach(async () => {
      ctx = await startStrapi('mixed-options', {
        auth: {
          // Legacy configuration
          options: {
            algorithm: 'HS256',
            issuer: 'legacy-issuer',
          },
          // New configuration (should take priority)
          sessions: {
            options: {
              algorithm: 'HS384',
              audience: 'new-audience',
              subject: 'new-subject',
            },
          },
        },
      });
    });

    test('Works with both legacy and new configuration (sessions.options priority)', async () => {
      const res = await request(ctx.server, '/admin/login', {
        method: 'POST',
        body: superAdminLoginInfo,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.token).toBeDefined();

      // Decode the JWT to verify mixed configuration
      const token = res.body.data.token;
      const decoded = jwt.decode(token, { complete: true }) as DecodedToken;

      expect(decoded?.header.alg).toBe('HS384'); // From sessions.options
      expect(decoded?.payload.iss).toBe('legacy-issuer'); // From legacy auth.options
      expect(decoded?.payload.aud).toBe('new-audience'); // From sessions.options
      expect(decoded?.payload.sub).toBe('new-subject'); // From sessions.options
    });
  });
});
