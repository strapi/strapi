'use strict';

/**
 * The role service assigns permissions without the role controller's i18n hook and permission
 * ceiling, and the admin token sync runs for one user.
 */
module.exports = {
  actions: {
    async assignPermissions({ strapi }, { roleId, permissions }) {
      await strapi.service('admin::role').assignPermissions(roleId, permissions);
    },
    async syncPermissionsForUser({ strapi }, { userId }) {
      await strapi.service('admin::api-token-admin').syncPermissionsForUser(userId);
    },
  },
};
