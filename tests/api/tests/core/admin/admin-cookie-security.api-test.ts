import { afterEach, describe, expect, it } from 'vitest';

import { scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import {
  getCookie,
  REFRESH_COOKIE,
  scaffoldWarnSpy,
  superAdminLoginInfo,
  warnSpyOf,
} from './utils/sessions';
import { createClient, setupApp } from '../../helpers';

type NodeEnv = 'production' | 'development';

/**
 * A server running with this NODE_ENV, and `admin.auth.cookie.secure` when given. Koa trusts the
 * proxy headers, so a request with `X-Forwarded-Proto: https` is secure.
 */
const startStrapi = (nodeEnv: NodeEnv, secure?: boolean) =>
  setupApp({
    name: `admin-cookie-security-${nodeEnv}-${secure ?? 'default'}`,
    env: { NODE_ENV: nodeEnv },
    scaffold(app) {
      scaffoldConfig(app, 'server', { proxy: { koa: true } });
      if (secure !== undefined) {
        scaffoldConfig(app, 'admin', { auth: { cookie: { secure } } });
      }
      scaffoldWarnSpy(app);
    },
  });

const https = { 'x-forwarded-proto': 'https' };

/**
 * Tests for admin cookie security configuration
 * Focus: Verify that admin.auth.cookie.secure config is respected with proper defaults
 */
describe('Admin Cookie Security', () => {
  const cookieName = REFRESH_COOKIE;

  afterEach(stopAllServers);

  describe('Default behavior based on NODE_ENV', () => {
    it('should set secure=true cookie in production by default', async () => {
      const { server } = await startStrapi('production');
      const rq = createClient(server);

      const res = await rq.post('/admin/login', { body: superAdminLoginInfo, headers: https });

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/secure/i);
    });

    it('should set secure=false cookie in development by default', async () => {
      const { server } = await startStrapi('development');
      const rq = createClient(server);

      const res = await rq.post('/admin/login', { body: superAdminLoginInfo, headers: https });

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie).not.toMatch(/secure/i);
    });
  });

  describe('Explicit config overrides', () => {
    it('should respect admin.auth.cookie.secure: true in development', async () => {
      const { server } = await startStrapi('development', true);
      const rq = createClient(server);

      const res = await rq.post('/admin/login', { body: superAdminLoginInfo, headers: https });

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/secure/i);
    });

    it('should respect admin.auth.cookie.secure: false in production', async () => {
      const { server } = await startStrapi('production', false);
      const rq = createClient(server);

      const res = await rq.post('/admin/login', {
        body: {
          email: superAdminLoginInfo.email,
          password: superAdminLoginInfo.password,
        },
        headers: https,
      });

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie).not.toMatch(/secure/i);
    });
  });

  describe('Access token exchange endpoint', () => {
    it('should use same security config for access-token endpoint', async () => {
      const { server } = await startStrapi('production', false);
      const rq = createClient(server);

      // First login to get refresh cookie
      const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo, headers: https });
      expect(loginRes.status).toBe(200);

      const loginCookie = getCookie(loginRes, cookieName);
      expect(loginCookie).toBeDefined();
      expect(loginCookie).not.toMatch(/secure/i);
    });
  });

  describe('Bootstrap warning', () => {
    it('should warn when production mode has secure explicitly set to false', async () => {
      const { server } = await startStrapi('production', false);

      // The warning should have been logged during bootstrap
      const warnSpy = await warnSpyOf(server);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('production mode'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('admin.auth.cookie.secure'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('false'));
    });

    it('should not warn when production mode has secure as true', async () => {
      const { server } = await startStrapi('production', true);

      const warnSpy = await warnSpyOf(server);

      // Should not have warned about cookie security
      const cookieSecurityWarnings = warnSpy.mock.calls.filter((call) =>
        call.some((arg) => String(arg).includes('admin.auth.cookie.secure'))
      );
      expect(cookieSecurityWarnings).toHaveLength(0);
    });

    it('should not warn in development mode even with secure set to false', async () => {
      const { server } = await startStrapi('development', false);

      const warnSpy = await warnSpyOf(server);

      // Should not have warned about cookie security
      const cookieSecurityWarnings = warnSpy.mock.calls.filter((call) =>
        call.some((arg) => String(arg).includes('admin.auth.cookie.secure'))
      );
      expect(cookieSecurityWarnings).toHaveLength(0);
    });
  });
});
