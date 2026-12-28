'use strict';

module.exports = {
  actions: {
    // Only the EE user service counts active users for the seat limit
    isEEUserService({ strapi }) {
      return typeof strapi.service('admin::user').getCurrentActiveUserCount === 'function';
    },

    // An active user with a password, as the old suite's `createUser` made it
    createUser({ strapi }, { user }) {
      return strapi
        .service('admin::user')
        .create({ registrationToken: null, isActive: true, ...user });
    },

    // JSON drops an undefined value: `{ value }` only equals `{ value: null }` for a null
    async call({ strapi }, { method, args = [] }) {
      return { value: await strapi.service('admin::user')[method](...args) };
    },
  },
};
