'use strict';

module.exports = {
  actions: {
    // Only the EE user service counts active users for the seat limit
    isEEUserService({ strapi }) {
      return typeof strapi.service('admin::user').getCurrentActiveUserCount === 'function';
    },

    // JSON drops an undefined value: `{ value }` only equals `{ value: null }` for a null
    async updateById({ strapi }, { id, attributes }) {
      return { value: await strapi.service('admin::user').updateById(id, attributes) };
    },
  },
};
