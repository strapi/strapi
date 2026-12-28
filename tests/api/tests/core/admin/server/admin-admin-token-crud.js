'use strict';

module.exports = {
  actions: {
    // `Date.now()` answers `now` until the server stops: a token expires at `Date.now() + lifespan`
    freezeDateNow(_, { now }) {
      Date.now = () => now;
    },

    syncPermissionsForUser({ strapi }, { userId }) {
      return strapi.service('admin::api-token-admin').syncPermissionsForUser(userId);
    },

    syncPermissionsForAllUsers({ strapi }) {
      return strapi.service('admin::api-token-admin').syncPermissionsForAllUsers();
    },
  },
};
