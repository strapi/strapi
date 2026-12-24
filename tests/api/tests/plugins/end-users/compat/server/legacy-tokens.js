'use strict';

/**
 * What the legacy tokens file does in the server and no route reaches: a Content API route that
 * answers who the legacy token names, the migration record the compat mode reads (written through
 * the plugin store, as the migration will), the cut-off the config holds, and a refresh session of
 * the old plugin's refresh mode.
 */

const UNTIL_KEY = 'plugin::end-users.compat.legacyJwt.until';

const store = (strapi) => strapi.store({ type: 'plugin', name: 'end-users' });

module.exports = {
  register({ strapi }) {
    strapi.server.routes({
      type: 'content-api',
      routes: [
        {
          method: 'GET',
          path: '/end-users-test/legacy',
          handler(ctx) {
            ctx.body = { documentId: ctx.state.user.documentId };
          },
          config: {
            auth: {
              strategies: ['users-permissions'],
              scope: ['plugin::end-users.permissions.forCaller'],
            },
          },
        },
      ],
    });
  },

  actions: {
    /** Writes the migration record (or removes it) and drops the cached read */
    async recordMigration({ strapi }, { record }) {
      if (record) {
        await store(strapi).set({ key: 'migration', value: record });
      } else {
        await store(strapi).delete({ key: 'migration' });
      }

      strapi.plugin('end-users').service('compat').clearCutoverCache();
    },

    /**
     * Makes the engine fail to end a session, as a database that is down would, and puts it back.
     * The engine object is the one the compat routes read from the plugin's `engine` service.
     */
    failRevocations({ strapi }, { fail }) {
      const engine = strapi.plugin('end-users').service('engine').get();

      if (fail) {
        engine.revokeSessionOriginal = engine.revokeSessionOriginal ?? engine.revokeSession;
        engine.revokeSession = async () => {
          throw new Error('revocation failed in the test');
        };
      } else if (engine.revokeSessionOriginal) {
        engine.revokeSession = engine.revokeSessionOriginal;
      }
    },

    /** Turns two-factor on or off for a user, as enrolling or disabling it would leave the row */
    async setTwoFactor({ strapi }, { documentId, enabled }) {
      await strapi.db
        .query('plugin::end-users.user')
        .update({ where: { documentId }, data: { twoFactorEnabled: enabled } });
    },

    /**
     * A refresh session of Users & Permissions' refresh mode: the refresh token it handed out, the
     * access token minted from it, and the session's id. It lives on the `users-permissions` origin
     * of the session manager, which the app defines while the compatibility mode is on. The tokens
     * are issued now, so they are from before a cutover recorded in the future.
     */
    async mintOldRefreshToken({ strapi }, { userId, deviceId }) {
      const manager = strapi.sessionManager('users-permissions');
      const refresh = await manager.generateRefreshToken(String(userId), deviceId, {
        type: 'refresh',
      });
      const access = await manager.generateAccessToken(refresh.token);

      if ('error' in access) {
        throw new Error(`mintOldRefreshToken: ${access.error}`);
      }

      return {
        refreshToken: refresh.token,
        accessToken: access.token,
        sessionId: refresh.sessionId,
      };
    },

    /** Sets the legacy cut-off the config holds, answering the one it replaced */
    setCutoff({ strapi }, { until }) {
      const original = strapi.config.get(UNTIL_KEY);

      strapi.config.set(UNTIL_KEY, until);

      return { original };
    },
  },
};
