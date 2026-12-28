'use strict';

/**
 * A plugin that sends its own value with the release form, under `plugins.spaces`. Its steps
 * record what they saw, for the test to read with `calls`. It also makes the releases whose name
 * starts with "Managed" read-only, and groups the entries of a release by their action.
 */

const { errors, z } = require('@strapi/utils');

const calls = { validatedIds: [], copyOfIds: [], afterSave: [] };

module.exports = {
  actions: {
    register({ strapi }) {
      strapi.service('admin::form-extensions').unstable_addInputParams('release', {
        spaces: {
          schema: z.object({ space: z.string().min(1) }),
          validate({ values, entityId, copyOf }) {
            calls.validatedIds.push(entityId ?? null);
            calls.copyOfIds.push(copyOf ?? null);

            if (values?.space === 'forbidden') {
              throw new errors.ValidationError('This space is not allowed');
            }
          },
          afterSave({ values, entityId }) {
            calls.afterSave.push({ entityId, values: values ?? null });

            if (values?.space === 'fail-after') {
              throw new Error('Could not store the space');
            }
          },
        },
      });

      strapi.service('admin::form-extensions').unstable_addReadOnlyReasons('release', {
        async spaces({ entityId }) {
          const release = await strapi.db
            .query('plugin::content-releases.release')
            .findOne({ where: { id: entityId }, select: ['name'] });

          return release?.name.startsWith('Managed') ? 'Managed from the Control center' : null;
        },
      });

      strapi
        .plugin('content-releases')
        .service('release-action')
        .unstable_addGroupBy({
          spaces: {
            sort: 'type',
            getGroupName: (action) => (action.type === 'publish' ? 'To publish' : 'To unpublish'),
          },
        });
    },

    calls() {
      return calls;
    },

    reset() {
      calls.validatedIds = [];
      calls.copyOfIds = [];
      calls.afterSave = [];
    },
  },
};
