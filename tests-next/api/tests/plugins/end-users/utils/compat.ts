import { createHash } from 'node:crypto';
import { runInServer, type Server } from '@strapi/tests-shared';

/**
 * The plugin config of an app with the Users & Permissions compatibility mode on. `overrides` is
 * merged over the `compat` group, key by key at the top level of the group.
 */
export const compatConfig = (overrides: Record<string, unknown> = {}) => ({
  compat: { usersPermissions: true, ...overrides },
});

/**
 * An old refresh session of Users & Permissions: the refresh token, the access token minted from it
 * and the session's id (`compat/server/legacy-tokens.js` must be scaffolded into the app).
 */
export const mintOldRefreshToken = (server: Server, userId: number, deviceId: string) =>
  runInServer<{ refreshToken: string; accessToken: string; sessionId: string }>(
    server,
    'legacy-tokens',
    'mintOldRefreshToken',
    { userId, deviceId }
  );

/**
 * Writes the record of a completed migration, which the compatibility mode reads to judge old
 * tokens and old confirmation links (`compat/server/legacy-tokens.js` must be scaffolded into the
 * app). `cutoverAt` is when the migration ended.
 */
export const recordCompletedMigration = (server: Server, cutoverAt: Date) =>
  runInServer(server, 'legacy-tokens', 'recordMigration', {
    record: { status: 'completed', cutoverAt: cutoverAt.toISOString() },
  });

/**
 * What the migration keeps in `confirmationToken` for a token Users & Permissions mailed: its
 * SHA-256, in hex. The link carries the token itself.
 */
export const hashedConfirmationToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');
