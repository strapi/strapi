import { afterEach, describe, expect, test } from 'vitest';
import { scaffoldConfig, scaffoldPlugin, stopAllServers, type Server } from '@strapi/tests-shared';

import { request, setupApp, type RequestOptions, type Response } from '../../../helpers';

/**
 * Tests for users-permissions cookie security configuration
 * Focus: Verify that plugin::users-permissions.sessions.cookie options are respected
 */
describe('Users-Permissions Cookie Security', () => {
  const cookieName = 'strapi_up_refresh';

  const testUser = {
    username: 'test-cookie-security',
    email: 'test-cookie-security@strapi.io',
    password: 'TestSecure1234!',
  };

  // A secure cookie needs an HTTPS request: the app trusts these proxy headers (`proxy.koa`)
  const HTTPS_HEADERS = { 'x-forwarded-proto': 'https', 'x-forwarded-port': '443' };

  const startStrapiInstance = async (
    name: string,
    nodeEnv: 'production' | 'development',
    sessions: Record<string, unknown>
  ) => {
    const { server } = await setupApp({
      name: `up-cookie-security-${name}`,
      scaffold(app) {
        scaffoldConfig(app, 'server', { proxy: { koa: true } });
        scaffoldPlugin(app, 'users-permissions', {
          config: { jwtManagement: 'refresh', sessions },
        });
      },
      seed: { users: [testUser] },
      env: { NODE_ENV: nodeEnv },
    });
    return server;
  };

  const rq = (
    server: Server,
    { url, headers, ...options }: Omit<RequestOptions, 'method'> & { url: string }
  ) =>
    request(server, `/api/auth${url}`, {
      ...options,
      method: 'POST',
      headers: { ...HTTPS_HEADERS, ...headers },
    });

  const login = (server: Server) =>
    rq(server, {
      url: '/local',
      body: { identifier: testUser.email, password: testUser.password },
    });

  const getCookie = (res: Response, name: string) => {
    const setCookies = res.headers.getSetCookie();
    return setCookies.find((c) => c.startsWith(`${name}=`));
  };

  const getSigCookie = (res: Response, name: string) => {
    const setCookies = res.headers.getSetCookie();
    return setCookies.find((c) => c.startsWith(`${name}.sig=`));
  };

  const getCookieHeader = (res: Response, name: string) => {
    const setCookies = res.headers.getSetCookie();
    return setCookies
      .map((cookie) => cookie.split(';')[0])
      .filter((cookie) => cookie.startsWith(`${name}=`) || cookie.startsWith(`${name}.sig=`))
      .join('; ');
  };

  const expectCookieLifetimeSeconds = (
    cookie: string,
    expectedSeconds: number,
    toleranceSeconds = 5
  ) => {
    const cookieLower = cookie.toLowerCase();
    const maxAgeMatch = cookieLower.match(/max-age=(\d+)/);

    if (maxAgeMatch) {
      expect(Number(maxAgeMatch[1])).toBe(expectedSeconds);
      return;
    }

    const expiresMatch = cookieLower.match(/expires=([^;]+)/);
    expect(expiresMatch).not.toBeNull();
    const expiresAt = new Date(expiresMatch![1].trim());
    const deltaSeconds = Math.round((expiresAt.getTime() - Date.now()) / 1000);
    expect(deltaSeconds).toBeGreaterThanOrEqual(expectedSeconds - toleranceSeconds);
    expect(deltaSeconds).toBeLessThanOrEqual(expectedSeconds + toleranceSeconds);
  };

  const expectSessionCookie = (cookie: string) => {
    const cookieLower = cookie.toLowerCase();
    expect(cookieLower).not.toMatch(/max-age=/);
    expect(cookieLower).not.toMatch(/expires=/);
  };

  afterEach(stopAllServers);

  describe('Default behavior based on NODE_ENV', () => {
    test('should set secure=true cookie in production by default (with httpOnly enabled)', async () => {
      const server = await startStrapiInstance('prod-default', 'production', { httpOnly: true });

      const res = await login(server);

      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie!.toLowerCase()).toMatch(/secure/);
      expect(cookie!.toLowerCase()).toMatch(/httponly/);
    });

    test('should set secure=false cookie in development by default (with httpOnly enabled)', async () => {
      const server = await startStrapiInstance('dev-default', 'development', { httpOnly: true });

      const res = await login(server);

      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie!.toLowerCase()).not.toMatch(/secure/);
      expect(cookie!.toLowerCase()).toMatch(/httponly/);
    });
  });

  describe('Explicit config overrides', () => {
    test('should respect sessions.cookie.secure: true in development', async () => {
      const server = await startStrapiInstance('dev-secure', 'development', {
        httpOnly: true,
        cookie: { secure: true },
      });

      const res = await login(server);

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie!.toLowerCase()).toMatch(/secure/);
    });

    test('should respect sessions.cookie.secure: false in production', async () => {
      const server = await startStrapiInstance('prod-insecure', 'production', {
        httpOnly: true,
        cookie: { secure: false },
      });

      const res = await login(server);

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expect(cookie!.toLowerCase()).not.toMatch(/secure/);
    });
  });

  describe('sessions.cookie.maxAge', () => {
    test('should set cookie lifetime on Set-Cookie when sessions.cookie.maxAge is configured', async () => {
      const server = await startStrapiInstance('dev-max-age', 'development', {
        httpOnly: true,
        cookie: { maxAge: 120000 },
      });

      const res = await login(server);

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expectCookieLifetimeSeconds(cookie!, 120);

      const sigCookie = getSigCookie(res, cookieName);
      expect(sigCookie).toBeDefined();
      expectCookieLifetimeSeconds(sigCookie!, 120);
    });

    test('should not set cookie lifetime when sessions.cookie.maxAge is not configured', async () => {
      const server = await startStrapiInstance('dev-default', 'development', { httpOnly: true });

      const res = await login(server);

      expect(res.status).toBe(200);

      const cookie = getCookie(res, cookieName);
      expect(cookie).toBeDefined();
      expectSessionCookie(cookie!);

      const sigCookie = getSigCookie(res, cookieName);
      expect(sigCookie).toBeDefined();
      expectSessionCookie(sigCookie!);
    });

    test('should set cookie lifetime on refresh rotation when sessions.cookie.maxAge is configured', async () => {
      const server = await startStrapiInstance('dev-max-age', 'development', {
        httpOnly: true,
        cookie: { maxAge: 120000 },
      });

      const loginRes = await login(server);

      expect(loginRes.status).toBe(200);

      const refreshCookie = getCookie(loginRes, cookieName);
      expect(refreshCookie).toBeDefined();

      const cookieHeader = getCookieHeader(loginRes, cookieName);
      expect(cookieHeader).not.toEqual('');

      const refreshRes = await rq(server, {
        url: '/refresh',
        headers: { Cookie: cookieHeader },
      });

      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.jwt).toEqual(expect.any(String));

      const rotatedCookie = getCookie(refreshRes, cookieName);
      expect(rotatedCookie).toBeDefined();
      expectCookieLifetimeSeconds(rotatedCookie!, 120);

      const rotatedSigCookie = getSigCookie(refreshRes, cookieName);
      expect(rotatedSigCookie).toBeDefined();
      expectCookieLifetimeSeconds(rotatedSigCookie!, 120);
    });
  });
});
