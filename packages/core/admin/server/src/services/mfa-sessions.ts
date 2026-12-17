import type { Modules } from '@strapi/types';

type AdminSessions = Pick<
  Modules.SessionManager.OriginSessionManagerService,
  'listSessions' | 'invalidateRefreshToken'
>;

/**
 * Signs out every device of `userId` but the one behind `keepSessionId`: for when an account's last
 * factor goes, and when an authenticator is set up or replaced.
 *
 * By *device*, not by session row. `listSessions` returns only active rows, but a rotation leaves
 * the superseded row behind with its original `expiresAt`, and the auth strategy's
 * `isSessionActive` does not consult status -- so evicting only the active row would leave another
 * device's pre-rotation access token working until it expired on its own.
 * `invalidateRefreshToken(userId, deviceId)` deletes every row for the device instead.
 *
 * With no `keepSessionId`, or one that is no longer in `listSessions`, it fails closed and signs out
 * every device rather than guess which is the caller's.
 */
export const signOutOtherDevices = async (
  sessions: AdminSessions,
  userId: string,
  keepSessionId?: string
): Promise<void> => {
  const listed = keepSessionId ? await sessions.listSessions(userId) : [];
  const kept = listed.find((session) => session.sessionId === keepSessionId);

  if (!kept?.deviceId) {
    await sessions.invalidateRefreshToken(userId);
    return;
  }

  const otherDeviceIds = new Set(
    listed
      .map((session) => session.deviceId)
      .filter((deviceId): deviceId is string => Boolean(deviceId) && deviceId !== kept.deviceId)
  );

  // One after another: the removals call this inside their transaction, on one connection
  for (const deviceId of otherDeviceIds) {
    await sessions.invalidateRefreshToken(userId, deviceId);
  }
};
