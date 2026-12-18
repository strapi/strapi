import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { Core } from '@strapi/types';

import { PLUGIN_ID } from '../constants';
import type { AuthEngine } from '../engine/types';

/**
 * The refresh token of the compatibility mode: a credential of its own, never the session token.
 *
 * A session token is a Bearer token on the Content API. If it were also the refresh token, a script
 * on the page that can read the response body (where the Bearer token goes) could rotate the session
 * for as long as it likes, and the `HttpOnly` cookie would protect nothing. So the refresh token
 * names the session and proves it came from this server, and works only at `/api/auth/refresh` and
 * `/api/auth/logout`; it is refused as a Bearer token anywhere else.
 *
 * `r1.<userId>.<sessionId>.<mac>`: the mac is an HMAC of the first three parts with a key derived
 * (HKDF) from the plugin's secret for this one purpose, so nobody can make one for a session they
 * only know the id of. The same secret signs Better Auth's cookies and keys other values the plugin
 * stores, so the key is never the secret itself, nor an HMAC of a short fixed word that a different
 * use of the secret could be made to produce. Nothing
 * is stored: rotating or ending the session ends the refresh token with it, because the session it
 * names is gone. The `r1` prefix tells it from an old Users & Permissions refresh token, a JWT.
 */
const PREFIX = 'r1';

/** Names this key's purpose, so no other use of the secret derives it. Change `v1` to rotate the key. */
const KEY_SALT = 'strapi-end-users';
const KEY_INFO = 'compat-refresh-token:v1';

const keyOf = (strapi: Core.Strapi): Buffer => {
  const secret = strapi.config.get<unknown>(`plugin::${PLUGIN_ID}.secret`);

  if (typeof secret !== 'string' || secret === '') {
    throw new Error('A refresh token needs the end-users secret.');
  }

  return Buffer.from(hkdfSync('sha256', secret, KEY_SALT, KEY_INFO, 32));
};

const macOf = (strapi: Core.Strapi, userId: string, sessionId: string): string =>
  createHmac('sha256', keyOf(strapi))
    .update(`${PREFIX}.${userId}.${sessionId}`)
    .digest('base64url');

/** The refresh token of a session. */
export const makeRefreshToken = (strapi: Core.Strapi, userId: string, sessionId: string): string =>
  `${PREFIX}.${userId}.${sessionId}.${macOf(strapi, userId, sessionId)}`;

/** Whether the value is shaped like a refresh token, whatever its mac says. */
export const looksLikeRefreshToken = (value: string): boolean => value.startsWith(`${PREFIX}.`);

/** The user and session a refresh token names, or `null` when it is not one this server made. */
export const readRefreshTokenParts = (
  strapi: Core.Strapi,
  value: string
): { userId: string; sessionId: string } | null => {
  const parts = value.split('.');

  if (parts.length !== 4 || parts[0] !== PREFIX || !parts[1] || !parts[2] || !parts[3]) {
    return null;
  }

  const [, userId, sessionId, mac] = parts;
  const expected = Buffer.from(macOf(strapi, userId, sessionId));
  const given = Buffer.from(mac);

  return given.length === expected.length && timingSafeEqual(given, expected)
    ? { userId, sessionId }
    : null;
};

/**
 * The refresh token for the session a Bearer token names, or `undefined` when there is no such
 * session (the token was not one the engine just made).
 */
export const refreshTokenFor = async (
  strapi: Core.Strapi,
  engine: AuthEngine,
  token: string
): Promise<string | undefined> => {
  const session = await engine.getSession(new Headers({ authorization: `Bearer ${token}` }));

  return session ? makeRefreshToken(strapi, String(session.userId), String(session.id)) : undefined;
};
