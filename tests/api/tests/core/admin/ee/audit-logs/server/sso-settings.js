'use strict';

/**
 * The SSO settings in the admin store, written in the server: the test plugin's routes are
 * content API routes, so this writes no audit row.
 */
module.exports = {
  actions: {
    async setProviders({ strapi }, providers) {
      const adminStore = strapi.store({ type: 'core', name: 'admin' });
      const authSettings = await adminStore.get({ key: 'auth' });
      await adminStore.set({ key: 'auth', value: { ...authSettings, providers } });
    },
  },
};
