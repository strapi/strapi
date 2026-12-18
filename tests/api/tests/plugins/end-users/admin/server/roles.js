'use strict';

/**
 * What the roles suite does with the plugin's role and permission services, which no route
 * reaches in the shape it needs (a role with its rows in one call, the stored rows of a role, a
 * diff the validation of the route would refuse), and the two settings it changes in the server.
 *
 * `register` puts a stand-in where `strapi.reload` is read, as `conditions.js` does: a condition
 * write asks the server to restart once its answer is on its way, which would restart the test
 * server for real. Only the one test that writes a condition triggers it.
 */

const ROLE_SERVICE = 'role';
const PERMISSION_SERVICE = 'permission';

module.exports = {
  register({ strapi }) {
    const reload = Object.assign(() => {}, {
      isWatching: true,
      isReloading: false,
      resumeWatching() {
        reload.isWatching = true;
      },
      // Called once by `strapi develop` at startup; nothing here restarts, so nothing to listen for
      onResumeWatching() {},
    });

    Object.defineProperty(strapi, 'reload', { get: () => reload, configurable: true });
  },

  actions: {
    /** A role with its permissions, as the service gives it: with its `revision` and the rows' `documentId`s */
    createRole({ strapi }, { name, permissions, ...rest }) {
      return strapi
        .plugin('end-users')
        .service(ROLE_SERVICE)
        .create({ name, ...(permissions ? { permissions } : {}), ...rest });
    },

    getRole({ strapi }, { documentId }) {
      return strapi.plugin('end-users').service(ROLE_SERVICE).get(documentId);
    },

    /** The permission service's diff, which throws what it refuses (the response carries its message) */
    async applyDiff({ strapi }, { documentId, diff }) {
      await strapi.plugin('end-users').service(PERMISSION_SERVICE).applyDiff(documentId, diff);
    },

    /** The permission rows stored for the role */
    findForRoles({ strapi }, { documentIds }) {
      return strapi.plugin('end-users').service(PERMISSION_SERVICE).findForRoles(documentIds);
    },

    /**
     * Sets `autoReload` (on under `strapi develop`, which the condition writes need) and gives the
     * value it had, so a test puts it back
     */
    setAutoReload({ strapi }, { value }) {
      const previous = strapi.config.get('autoReload');

      strapi.config.set('autoReload', value);

      return { previous: previous ?? null };
    },
  },
};
