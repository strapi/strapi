import path from 'node:path';

import { vi } from 'vitest';

import { runInServer, scaffoldServerScript, type App, type Server } from '@strapi/tests-shared';

import { request, SUPER_ADMIN, type Response } from '../../../helpers';

/** `REFRESH_COOKIE_NAME` of @strapi/admin (`shared/utils/session-auth.ts`). */
export const REFRESH_COOKIE = 'strapi_admin_refresh';

/** The credentials of `SUPER_ADMIN`, for `POST /admin/login`. */
export const superAdminLoginInfo = { email: SUPER_ADMIN.email, password: SUPER_ADMIN.password };

/** The `Set-Cookie` header of the cookie `name`, if the response sets it. */
export const getCookie = (res: Response, name: string): string | undefined =>
  res.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`));

/** A value of the server's config. */
export const getServerConfig = async <T>(server: Server, path: string): Promise<T> => {
  const res = await request(server, '/api/tests/config', { query: { path } });
  if (res.status !== 200) {
    throw new Error(`Reading ${path} failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.value as T;
};

/** The secret the server signs admin tokens with. */
export const getAdminSecret = (server: Server) =>
  getServerConfig<string>(server, 'admin.auth.secret');

/** Record the server's `strapi.log.warn` calls from its register phase on (`warnSpyOf`). */
export const scaffoldWarnSpy = (app: App) =>
  scaffoldServerScript(app, path.join(__dirname, '../server/admin-auth-warnings.js'));

/** The `strapi.log.warn` calls of a server since it booted, in a mock. */
export const warnSpyOf = async (server: Server) => {
  const warnSpy = vi.fn();
  for (const args of await runInServer<string[][]>(server, 'admin-auth-warnings', 'warnCalls')) {
    warnSpy(...args);
  }
  return warnSpy;
};
