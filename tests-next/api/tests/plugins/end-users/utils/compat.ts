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
