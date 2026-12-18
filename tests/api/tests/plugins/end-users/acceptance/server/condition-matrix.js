'use strict';

/**
 * A second role for a user, made and dropped through the plugin's own services (the permission
 * service clears the ability cache, as in production). No route gives an end user several roles.
 */

const USER_UID = 'plugin::end-users.user';

module.exports = {
  actions: {
    /** Creates a role holding `rows` and connects it to the user, next to the roles they have */
    async addRole({ strapi }, { userDocumentId, name, rows }) {
      const plugin = strapi.plugin('end-users');
      const role = await plugin.service('role').create({ name });

      await plugin.service('permission').applyDiff(role.documentId, {
        create: rows,
        update: [],
        delete: [],
      });
      await strapi.documents(USER_UID).update({
        documentId: userDocumentId,
        data: { roles: { connect: [role.documentId] } },
      });

      return { documentId: role.documentId };
    },

    /** Disconnects the role from the user and deletes it */
    async dropRole({ strapi }, { userDocumentId, roleDocumentId }) {
      await strapi.documents(USER_UID).update({
        documentId: userDocumentId,
        data: { roles: { disconnect: [roleDocumentId] } },
      });
      await strapi.plugin('end-users').service('role').delete(roleDocumentId);
    },
  },
};
