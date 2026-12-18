'use strict';

/**
 * A condition write asks the server to restart once its answer is on its way. Here that would
 * restart the server for real: `register` puts a stand-in where `strapi.reload` is read, which
 * records nothing and restarts nothing, and keeps the two flags the service sets (`isWatching`
 * off while a write waits for its restart, so the file watcher does not restart on the file it
 * wrote). The service then goes on refusing writes, as it does while the restart is awaited.
 */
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
    /** A role that uses a condition, which the service then refuses to delete */
    async createRole({ strapi }, { name, permissions }) {
      await strapi.plugin('end-users').service('role').create({ name, permissions });
    },
  },
};
