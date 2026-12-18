'use strict';

/**
 * Writes the migration record and report the way the migration does, through the plugin's store
 * (the plugin keeps them under `migration` and `migration-report`). No route writes them.
 */
const store = (strapi) => strapi.store({ type: 'plugin', name: 'end-users' });

module.exports = {
  actions: {
    async set({ strapi }, { key, value }) {
      await store(strapi).set({ key, value });
    },
  },
};
