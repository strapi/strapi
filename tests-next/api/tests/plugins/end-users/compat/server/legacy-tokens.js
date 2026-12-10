'use strict';

/**
 * What the legacy tokens file does in the server and no route reaches: a Content API route that
 * answers who the legacy token names, the migration record the compat mode reads (written through
 * the plugin store, as the migration will), and the cut-off the config holds.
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

    /** Sets the legacy cut-off the config holds, answering the one it replaced */
    setCutoff({ strapi }, { until }) {
      const original = strapi.config.get(UNTIL_KEY);

      strapi.config.set(UNTIL_KEY, until);

      return { original };
    },
  },
};
