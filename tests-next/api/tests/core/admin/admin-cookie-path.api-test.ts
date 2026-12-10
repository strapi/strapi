import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import { REFRESH_COOKIE, superAdminLoginInfo } from './utils/sessions';
import { createClient, setupApp, type Response, type TestApp } from '../../helpers';

/**
 * The admin panel moves with `admin.url`, the admin API does not: it stays under
 * `/admin`, behind any `server.url` subpath. A browser only attaches a cookie to
 * requests whose path its `Path` attribute matches, so these tests replay the
 * login and refresh round trip the way a browser would and check that the
 * refresh cookie still reaches `POST /admin/access-token`.
 */
describe('Admin auth cookie path', () => {
  // RFC 6265 section 5.1.4 path-match.
  const pathMatches = (cookiePath: string, requestPath: string) =>
    requestPath === cookiePath ||
    (requestPath.startsWith(cookiePath) &&
      (cookiePath.endsWith('/') || requestPath.charAt(cookiePath.length) === '/'));

  const parseSetCookies = (res: Response) =>
    res.headers.getSetCookie().map((header) => {
      const [pair, ...attributes] = header.split(';').map((part) => part.trim());
      const pathAttribute = attributes.find((attr) => attr.toLowerCase().startsWith('path='));
      return {
        name: pair.split('=')[0],
        pair,
        path: pathAttribute?.slice('path='.length),
      };
    });

  // The Cookie header a browser builds for `browserPath` from the cookies set by `res`.
  const cookieHeaderFor = (res: Response, browserPath: string) =>
    parseSetCookies(res)
      .filter(({ path }) => path !== undefined && pathMatches(path, browserPath))
      .map(({ pair }) => pair)
      .join('; ');

  // `config`: the app's config files (`scaffoldConfig`), by name.
  const scenarios = [
    {
      name: 'default admin.url',
      app: 'default',
      config: {},
      // Path the browser requests for the refresh endpoint.
      browserRefreshPath: '/admin/access-token',
      expectedRefreshCookiePath: '/admin',
    },
    {
      name: "admin.url: '/dashboard'",
      app: 'dashboard',
      config: { admin: { url: '/dashboard' } },
      browserRefreshPath: '/admin/access-token',
      expectedRefreshCookiePath: '/admin',
    },
    {
      name: "admin.url: '/dashboard' with the old admin.auth.cookie.path: '/dashboard' workaround",
      app: 'dashboard-cookie-path',
      config: { admin: { url: '/dashboard', auth: { cookie: { path: '/dashboard' } } } },
      browserRefreshPath: '/admin/access-token',
      expectedRefreshCookiePath: '/admin',
    },
    {
      name: "server.url: 'https://example.com/strapi' behind a proxy that strips /strapi",
      app: 'server-subpath',
      config: { server: { url: 'https://example.com/strapi' } },
      browserRefreshPath: '/strapi/admin/access-token',
      expectedRefreshCookiePath: '/strapi/admin',
    },
  ];

  describe.each(scenarios)(
    '$name',
    ({ app: appName, config, browserRefreshPath, expectedRefreshCookiePath }) => {
      let ctx: TestApp;

      beforeAll(async () => {
        ctx = await setupApp({
          name: `admin-cookie-path-${appName}`,
          scaffold(app) {
            for (const [file, values] of Object.entries(config)) {
              scaffoldConfig(app, file, values);
            }
          },
        });
      });

      afterAll(stopAllServers);

      it('logs in and refreshes the access token with the cookies a browser would send', async () => {
        const rq = createClient(ctx.server);

        const loginRes = await rq.post('/admin/login', { body: superAdminLoginInfo });
        expect(loginRes.status).toBe(200);

        // The proxy (if any) strips the server.url prefix, so Strapi always sees /admin/access-token.
        const refreshRes = await rq.post('/admin/access-token', {
          headers: { Cookie: cookieHeaderFor(loginRes, browserRefreshPath) },
        });

        expect(refreshRes.status).toBe(200);
        expect(refreshRes.body?.data?.token).toEqual(expect.any(String));

        const refreshCookie = parseSetCookies(loginRes).find(({ name }) => name === REFRESH_COOKIE);
        const rotatedCookie = parseSetCookies(refreshRes).find(
          ({ name }) => name === REFRESH_COOKIE
        );
        expect(refreshCookie?.path).toBe(expectedRefreshCookiePath);
        expect(rotatedCookie?.path).toBe(expectedRefreshCookiePath);
      });
    }
  );
});
