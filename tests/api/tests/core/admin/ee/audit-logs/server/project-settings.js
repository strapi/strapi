'use strict';

/**
 * The project settings in the admin store, written in the server: the test plugin's routes are
 * content API routes, so this writes no audit row.
 */
module.exports = {
  actions: {
    async setProjectSettings({ strapi }, value) {
      await strapi.store({ type: 'core', name: 'admin' }).set({ key: 'project-settings', value });
    },
  },
};
