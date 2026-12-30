import { errors, getDeviceName, sanitizeSessionEntry, sortSessionsForDisplay } from '@strapi/utils';
import type { Core } from '@strapi/types';

import { PLUGIN_ID, USER_UID } from '../../constants';
import type { AuthEngine, EngineSession, IssuedSession } from '../../engine/types';
import { maxSessionLifespanMs, pastAbsoluteLimit } from '../../config/session-lifetime';
import type compatService from '../../services/compat';
import type { CompatConfig } from '../config';
import { upError } from '../errors';
import { legacyTokenCutoff, readLegacyCutover } from '../legacy-jwt';
import { revokeLegacySessions } from '../legacy-sessions';
import { LEGACY_ORIGIN } from '../origin';
import {
  looksLikeRefreshToken,
  makeRefreshToken,
  readRefreshTokenParts,
} from '../refresh-credential';
import {
  clearRefreshCookie,
  hasRefreshCookie,
  readRefreshToken,
  wantsRefreshCookie,
  writeRefreshCookie,
} from '../refresh-cookie';
import { ok } from './result';
import { engineOf, plain } from './shared';
import type { CompatResult } from '../types';

interface RequestInput {
  body?: unknown;
  headers: Headers | undefined;
}

/** The table behind the session manager, where the old refresh tokens' sessions are kept. */
const LEGACY_SESSION_UID = 'admin::session';

const NOT_FOUND: CompatResult = { status: 404, body: upError('NotFoundError', 'Not Found') };

const MISSING_AUTHENTICATION: CompatResult = {
  status: 401,
  body: upError('UnauthorizedError', 'Missing authentication'),
};

const INVALID_REFRESH_TOKEN: CompatResult = {
  status: 401,
  body: upError('UnauthorizedError', 'Invalid refresh token'),
};

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** The engine refuses a session it will not make (a banned user) with a Strapi error of its own. */
const refusedSession = (error: unknown): CompatResult | null =>
  error instanceof errors.ForbiddenError
    ? { status: 403, body: upError('ForbiddenError', error.message, error.details) }
    : null;

/** The session behind the request's credentials, or `null`. */
const callerOf = (engine: AuthEngine, headers: Headers | undefined) =>
  engine.getSession(new Headers(headers));

/**
 * Signs the session a refresh token names out and gives its user a new one on the same device: the
 * rotation. The session is claimed first, with one conditional delete that succeeds for one request
 * only, and the new session is made only after that. The token it replaces stops working at once, so
 * a replay, or a request that lost the race, is a refusal. A session of an impersonation is never
 * rotated.
 *
 * The new session carries on the chain of the old one: it keeps the moment the first sign-in
 * happened, so its absolute lifetime (`session.maxSessionLifespan`) runs from there and rotating
 * never starts it again. A chain that has reached it ends here.
 */
const rotate = async (
  strapi: Core.Strapi,
  engine: AuthEngine,
  named: { userId: string; sessionId: string },
  headers: Headers | undefined
): Promise<IssuedSession | null> => {
  // Only a session that is still open: the list leaves out one that has expired
  const session = (await engine.listSessions(named.userId)).find(
    ({ id }) => String(id) === named.sessionId
  );

  if (!session || session.impersonatedBy) {
    return null;
  }

  if (pastAbsoluteLimit(session.chainStartedAt, maxSessionLifespanMs(strapi))) {
    // Over for good: the session is taken away so it does not linger until it expires
    await engine.claimSession(session.userId, session.id);

    return null;
  }

  const claimed = await engine.claimSession(session.userId, session.id);

  if (!claimed) {
    return null;
  }

  return engine.createSession(claimed.userId, {
    ipAddress: claimed.ipAddress,
    userAgent: headers?.get('user-agent') ?? claimed.userAgent,
    ...(claimed.deviceId ? { deviceId: claimed.deviceId } : {}),
    // The rotation is the same sign-in, so it keeps a second factor the old session passed
    passedSecondFactor: claimed.passedSecondFactor,
    chainStartedAt: claimed.chainStartedAt,
  });
};

/**
 * An old refresh token, from the `users-permissions` origin, exchanged for a session that keeps the
 * old one's device. Accepted on the terms of an old access token: before the legacy token cut-off, once a
 * completed migration is recorded, and only when it was issued no later than the cutover (the
 * session's own creation time). The old session is claimed first, with one conditional delete that
 * succeeds for one request only, and the new session is made after that, so the token cannot be
 * used twice.
 */
const exchangeLegacy = async (
  strapi: Core.Strapi,
  cfg: CompatConfig,
  engine: AuthEngine,
  token: string,
  headers: Headers | undefined
): Promise<IssuedSession | null> => {
  const until = await legacyTokenCutoff(strapi, cfg);

  if (!until || until.getTime() <= Date.now() || !strapi.sessionManager.hasOrigin(LEGACY_ORIGIN)) {
    return null;
  }

  const cutover = await readLegacyCutover(strapi);

  if (!cutover) {
    return null;
  }

  const manager = strapi.sessionManager(LEGACY_ORIGIN);
  const validation = await manager.validateRefreshToken(token);

  if (!validation.isValid) {
    return null;
  }

  // The token carries no issue time of its own: the session it names does. That is the active
  // record, made when the token was issued or rotated.
  const old = (await manager.listSessions(validation.userId)).find(
    ({ sessionId }) => sessionId === validation.sessionId
  );

  if (!old?.createdAt || new Date(old.createdAt).getTime() > cutover.getTime()) {
    return null;
  }

  const user = (await strapi.db.query(USER_UID).findOne({
    where: { id: Number(validation.userId) },
    select: ['documentId', 'twoFactorEnabled'],
  })) as {
    documentId?: string;
    twoFactorEnabled?: boolean | null;
  } | null;

  // The new session would carry no second factor, so a user who has one signs in again with it
  if (!user?.documentId || user.twoFactorEnabled === true) {
    return null;
  }

  // The manager's own revoke reads and then deletes, and tells both of two racing requests it
  // succeeded. This delete names the session, its user and the origin in one statement, and its
  // count says whether this request removed it.
  const { count } = (await strapi.db.query(LEGACY_SESSION_UID).deleteMany({
    where: { sessionId: validation.sessionId, userId: validation.userId, origin: LEGACY_ORIGIN },
  })) as { count: number };

  if (count !== 1) {
    return null;
  }

  const next = await engine.createSession(user.documentId, {
    userAgent: headers?.get('user-agent'),
    ...(old.deviceId ? { deviceId: old.deviceId } : {}),
    // An old Users & Permissions session never passed a second factor (it had none to pass), so the
    // new session starts unmarked and a role that requires one asks for it
    passedSecondFactor: false,
  });

  // A device that only ever comes back to refresh is still on an old token: it counts as one, so
  // the hit counter shows when the cut-off can be set
  (strapi.plugin(PLUGIN_ID).service('compat') as ReturnType<typeof compatService>).recordLegacyHit(
    'access'
  );

  return next;
};

/**
 * `POST /api/auth/refresh`: the refresh token from the cookie, or from the body's `refreshToken`
 * when there is no cookie. The refresh token of a session is rotated, an old Users & Permissions
 * refresh token exchanged. The answer is `{ jwt, refreshToken }`, or `{ jwt }` and the cookie: the
 * refresh token is never in both, and never the same value as `jwt`.
 */
export const refresh = async (
  strapi: Core.Strapi,
  cfg: CompatConfig,
  { body, headers }: RequestInput
): Promise<CompatResult> => {
  if (!cfg.refresh.enabled) {
    return NOT_FOUND;
  }

  const token = readRefreshToken(cfg, headers, body);

  if (!token) {
    return { status: 400, body: upError('BadRequestError', 'Missing refresh token') };
  }

  const engine = engineOf(strapi);

  try {
    let next: IssuedSession | null;

    if (looksLikeRefreshToken(token)) {
      const named = readRefreshTokenParts(strapi, token);

      next = named ? await rotate(strapi, engine, named, headers) : null;
    } else {
      // Not one of ours: an old Users & Permissions refresh token, or nothing. A session token is
      // not a refresh token, so a script that holds only the Bearer token cannot refresh with it.
      next = await exchangeLegacy(strapi, cfg, engine, token, headers);
    }

    if (next === null) {
      return INVALID_REFRESH_TOKEN;
    }

    const refreshToken = makeRefreshToken(strapi, String(next.userId), String(next.id));

    // In cookie mode the refresh token is only in the cookie: the body holds the Bearer token, which
    // is not a refresh token, so a script that reads the body cannot refresh
    return wantsRefreshCookie(cfg, headers)
      ? ok({ jwt: next.token }, [writeRefreshCookie(cfg, refreshToken)])
      : ok({ jwt: next.token, refreshToken });
  } catch (error) {
    const refused = refusedSession(error);

    if (refused === null) {
      throw error;
    }

    return refused;
  }
};

/**
 * The sessions a plain logout ends: the caller's own, and the one the refresh token names when it
 * is another live session of the same user. The caller asked to sign out, so the session the
 * request was made with does not stay open because the refresh token pointed elsewhere.
 */
const sessionsToEnd = async (
  strapi: Core.Strapi,
  engine: AuthEngine,
  cfg: CompatConfig,
  caller: EngineSession,
  { body, headers }: RequestInput
): Promise<string[]> => {
  const own = String(caller.id);
  const token = readRefreshToken(cfg, headers, body);
  const named = token ? readRefreshTokenParts(strapi, token) : null;

  if (named?.userId !== String(caller.userId) || named.sessionId === own) {
    return [own];
  }

  const held = await engine.listSessions(caller.userId);

  return held.some(({ id }) => String(id) === named.sessionId) ? [own, named.sessionId] : [own];
};

/**
 * `POST /api/auth/logout`: `{ scope: 'all' }` signs every session of the caller out,
 * `{ deviceId }` the sessions of one device, anything else the current session and the one the
 * refresh token names, when that is another session of the caller's. The refresh cookie is cleared when the request carries it or would have been
 * given one, whatever happens next. A failure while revoking is logged and answered with a 500, not
 * with success: the client would otherwise believe a session that is still open is closed.
 */
export const logout = async (
  strapi: Core.Strapi,
  cfg: CompatConfig,
  input: RequestInput
): Promise<CompatResult> => {
  if (!cfg.refresh.enabled) {
    return NOT_FOUND;
  }

  const engine = engineOf(strapi);
  const caller = await callerOf(engine, input.headers);

  if (!caller) {
    return MISSING_AUTHENTICATION;
  }

  const { scope, deviceId } = plain(input.body);
  const device = nonEmpty(deviceId);

  let revoked = true;

  try {
    if (scope === 'all') {
      // The engine signs out the old Users & Permissions sessions with the rest
      await engine.revokeSessions(caller.userId);
    } else if (device) {
      await engine.revokeDevice(caller.userId, device);
      await revokeLegacySessions(strapi, caller.userId, device);
    } else {
      for (const sessionId of await sessionsToEnd(strapi, engine, cfg, caller, input)) {
        await engine.revokeSession(caller.userId, sessionId);
      }
    }
  } catch (error) {
    // The cookie is cleared below all the same, but the answer must not say the session is over
    strapi.log.error('Logout failed', error);
    revoked = false;
  }

  const clear =
    wantsRefreshCookie(cfg, input.headers) || hasRefreshCookie(cfg, input.headers)
      ? [clearRefreshCookie(cfg)]
      : [];

  if (!revoked) {
    return {
      status: 500,
      body: upError('InternalServerError', 'Could not sign out. Try again.'),
      ...(clear.length > 0 ? { cookies: clear } : {}),
    };
  }

  return ok({ ok: true }, clear);
};

/**
 * `GET /api/auth/sessions`: the caller's active sessions, the current one first and then the most
 * recently used. A session shows when it began, a device name read from its user agent, and never
 * its token.
 */
export const sessions = async (
  strapi: Core.Strapi,
  cfg: CompatConfig,
  { headers }: RequestInput
): Promise<CompatResult> => {
  if (!cfg.refresh.enabled) {
    return NOT_FOUND;
  }

  const engine = engineOf(strapi);
  const caller = await callerOf(engine, headers);

  if (!caller) {
    return MISSING_AUTHENTICATION;
  }

  const held = await engine.listSessions(caller.userId);
  const data = held.map((session) =>
    sanitizeSessionEntry(
      {
        sessionId: session.id,
        deviceId: session.deviceId ?? undefined,
        createdAt: session.updatedAt,
        metadata: {
          loginAt: session.createdAt.toISOString(),
          deviceName: getDeviceName(session.userAgent),
        },
      },
      caller.id
    )
  );

  return ok({ data: sortSessionsForDisplay(data) });
};

/**
 * `DELETE /api/auth/sessions/:sessionId`: signs one of the caller's sessions out. Another user's
 * session, or none, is `Session not found`.
 */
export const revokeSession = async (
  strapi: Core.Strapi,
  cfg: CompatConfig,
  { headers, sessionId }: RequestInput & { sessionId: string }
): Promise<CompatResult> => {
  if (!cfg.refresh.enabled) {
    return NOT_FOUND;
  }

  const engine = engineOf(strapi);
  const caller = await callerOf(engine, headers);

  if (!caller) {
    return MISSING_AUTHENTICATION;
  }

  try {
    await engine.revokeSession(caller.userId, sessionId);
  } catch (error) {
    if (error instanceof errors.NotFoundError) {
      return { status: 404, body: upError('NotFoundError', 'Session not found') };
    }

    throw error;
  }

  return ok({ data: {} });
};
