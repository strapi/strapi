'use strict';

/**
 * What the permission and compatibility suites set up in the server and no route reaches: the
 * permissions of a built-in role, and an end user with a credential account of a known password.
 * Both go through the plugin's own services, so the ability cache is cleared as it is in production.
 */

const bcrypt = require('bcryptjs');

const USER_UID = 'plugin::end-users.user';
const ACCOUNT_UID = 'plugin::end-users.account';

module.exports = {
  actions: {
    /**
     * Replaces every permission of the role with this `type` (`public`, `authenticated`, or
     * `custom` for the first custom role) by `rows`, in one diff. Rows are stored as given.
     */
    async setRolePermissions({ strapi }, { roleType, rows }) {
      const plugin = strapi.plugin('end-users');
      const roles = await plugin.service('role').list();
      const role = roles.find(({ type }) => type === roleType);

      if (!role) {
        throw new Error(`setRolePermissions: there is no role of type "${roleType}"`);
      }

      const permissions = plugin.service('permission');
      const held = await permissions.findForRoles([role.documentId]);

      await permissions.applyDiff(role.documentId, {
        create: rows.map(({ action, subject = null, properties = {}, conditions = [] }) => ({
          action,
          subject,
          properties,
          conditions,
        })),
        update: [],
        delete: held.map(({ documentId }) => documentId),
      });
    },

    /**
     * Creates an end user through the Document Service, with a credential account whose hash is
     * made here from the password the test gives.
     */
    async seedUpUser({ strapi }, opts) {
      const user = await strapi.documents(USER_UID).create({
        data: {
          email: opts.email,
          username: opts.username ?? null,
          name: opts.email.split('@')[0],
          emailVerified: opts.confirmed ?? true,
          banned: opts.blocked ?? false,
        },
      });

      if (opts.credential !== false) {
        const hash =
          opts.hash === 'bcrypt'
            ? bcrypt.hashSync(opts.password, 4)
            : await strapi.plugin('end-users').service('engine').get().hashPassword(opts.password);

        await strapi.documents(ACCOUNT_UID).create({
          data: {
            userId: user.documentId,
            providerId: 'credential',
            accountId: user.documentId,
            password: hash,
          },
        });
      }

      return { id: user.id, documentId: user.documentId };
    },

    /** The attributes a permission can name for a content type: what the admin lists in a role */
    visibleFields({ strapi }, { uid }) {
      const { contentTypes } = require('@strapi/utils');

      return contentTypes.getVisibleAttributes(strapi.contentTypes[uid]);
    },
  },
};
