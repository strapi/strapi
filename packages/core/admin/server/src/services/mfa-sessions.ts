import type { Modules } from '@strapi/types';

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
