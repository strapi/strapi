'use strict';

let unregister = null;

module.exports = {
  actions: {
    // Like a scoping plugin: the scope reads the plugin value of the current request
    registerDemoScope({ strapi }) {
      unregister?.();
      unregister = strapi.db.unstable_scopes.register({
        where({ uid }) {
          const query = strapi.requestContext.get()?.request.query;
          const action = query?.plugins?.demo?.action;

          return uid === 'admin::audit-log' && typeof action === 'string' ? { action } : null;
        },
      });
    },

    unregisterDemoScope() {
      unregister?.();
      unregister = null;
    },
  },
};
