import { errors } from '@strapi/utils';
import type { Core, Modules } from '@strapi/types';
import { sessionFamilyOf, type AdminSessionFamily } from '../../../shared/utils/session-auth';

const { ApplicationError } = errors;

type AdminSessions = Pick<
  Modules.SessionManager.OriginSessionManagerService,
  'findSession' | 'invalidateOtherFamilies' | 'invalidateRefreshToken'
>;

/**
 * Signs out every login of `userId` but the one behind `keepSessionId`: for when an account's last
 * factor goes, and when an authenticator is set up or replaced.
 *
 * By login *family*: the family of the kept session is read from its own row (server-generated,
 * never the client's `deviceId`), then every other row of the user goes in one statement, whatever
 * its status. A rotation leaves the superseded row behind with its original `expiresAt`, and the
 * auth strategy's `isSessionActive` does not consult status, so the rotated rows of another login
 * must go too.
 *
 * With no `keepSessionId`, or one that names no session of this user, it fails closed and signs
 * out every login rather than guess which is the caller's.
 */
export const signOutOtherLogins = async (
  sessions: AdminSessions,
  userId: string,
  keepSessionId?: string
): Promise<void> => {
  const kept = keepSessionId ? await sessions.findSession(keepSessionId) : null;

  if (kept?.userId !== userId) {
    await sessions.invalidateRefreshToken(userId);
    return;
  }

  await sessions.invalidateOtherFamilies(userId, kept.familyId);
};

/**
 * Every read and eviction of admin sessions the two-factor code does, through the session manager.
 */
export const createMfaSessions = (strapi: Core.Strapi) => {
  /**
   * The login family behind a session id (see `buildAdminSessionMetadata`). Events are owned by a
   * family, not a session: every refresh mints a new `sessionId`, so an event keyed on the session
   * that caused it stopped being recognised as its own after the first refresh.
   */
  const sessionFamily = async (sessionId?: string): Promise<AdminSessionFamily | null> => {
    if (!sessionId) {
      return null;
    }
    if (!strapi.sessionManager?.hasOrigin('admin')) {
      return null;
    }
    const row = await strapi.sessionManager('admin').findSession(sessionId);
    return row ? sessionFamilyOf(row) : null;
  };

  /**
   * Whether another live login of this user began before `family`. When one did, `family` is not
   * the only witness of what happened before it began, so it must not clear those notices: an
   * attacker who signs in beside the holder would otherwise dismiss the evidence of their own
   * arrival before the holder's session ever showed it. With no older login, nobody else could
   * have seen them, and this one must be able to dismiss them or they never go away.
   */
  const hasOlderLiveFamily = async (userId: string, family: AdminSessionFamily) => {
    if (!strapi.sessionManager?.hasOrigin('admin')) {
      return true;
    }
    const sessions = await strapi.sessionManager('admin').listSessions(String(userId));
    return sessions.some((session) => {
      const other = sessionFamilyOf(session);
      return other.familyId !== family.familyId && other.startedAt < family.startedAt;
    });
  };

  const invalidateAllSessions = async (userId: string): Promise<void> => {
    if (strapi.sessionManager?.hasOrigin('admin')) {
      await strapi.sessionManager('admin').invalidateRefreshToken(userId);
      return;
    }
    // User id only, never anything session- or token-shaped.
    strapi.log.warn(
      `Admin session origin is not registered; sessions for admin user ${userId} were not invalidated on lock.`
    );
  };

  /**
   * Signs every login of the account out but the caller's (`keepSessionId`), for a removal that
   * leaves the account with no factor and for an enrolment. The removals call it inside their own
   * transaction, before the change is recorded: if the eviction fails, the removal rolls back and
   * the factor stays. Refuses rather than skip the eviction on a deployment without admin sessions.
   */
  const evictOtherLogins = async (userId: string, keepSessionId?: string): Promise<void> => {
    if (!strapi.sessionManager?.hasOrigin('admin')) {
      throw new ApplicationError('Admin sessions could not be signed out');
    }
    await signOutOtherLogins(strapi.sessionManager('admin'), userId, keepSessionId);
  };

  return { sessionFamily, hasOlderLiveFamily, invalidateAllSessions, evictOtherLogins };
};

export type MfaSessions = ReturnType<typeof createMfaSessions>;
