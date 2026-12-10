'use strict';

/**
 * A plugin that makes some roles read-only with `unstable_addReadOnlyReasons`, and a plugin step
 * that must never run for them. Both record what they saw, for the test to read.
 */

// Turns the plugin's reason lookup into one that fails, as a broken plugin would
let failReasonLookup = false;
// What each reason call got from the request: the user's id and what their ability allows
const reasonContexts = [];
// The entityId each run of the plugin step got
const pluginStepEntityIds = [];

module.exports = {
  actions: {
    addReadOnlyReasons({ strapi }, { prefix, reason }) {
      strapi.service('admin::form-extensions').unstable_addReadOnlyReasons('role', {
        async spaces({ entityId, user, ability }) {
          reasonContexts.push({
            userId: user?.id,
            canReadRoles: ability?.can?.('admin::roles.read'),
          });

          if (failReasonLookup) {
            throw new Error('The space lookup failed');
          }

          const role = await strapi.db.query('admin::role').findOne({ where: { id: entityId } });

          return role?.name.startsWith(`${prefix}_shared`) ? reason : null;
        },
      });
    },

    addPluginStep({ strapi }) {
      strapi.service('admin::form-extensions').unstable_addInputParams('role', {
        'read-only-probe': {
          validate({ entityId }) {
            pluginStepEntityIds.push(entityId);
          },
        },
      });
    },

    setFailReasonLookup(_ctx, { fail }) {
      failReasonLookup = fail;
    },

    takeReasonContexts() {
      return reasonContexts.splice(0);
    },

    takePluginStepEntityIds() {
      return pluginStepEntityIds.splice(0);
    },
  },
};
