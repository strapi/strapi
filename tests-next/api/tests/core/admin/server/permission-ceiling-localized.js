'use strict';

/**
 * Assigns permissions to a role with the admin role service: without the role controller's i18n
 * hook and permission ceiling, so a row is stored as given.
 */
module.exports = {
  actions: {
    async assignPermissions({ strapi }, { roleId, permissions }) {
      await strapi.service('admin::role').assignPermissions(roleId, permissions);
    },
  },
};
