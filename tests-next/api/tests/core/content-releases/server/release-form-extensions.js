'use strict';

/**
 * A plugin that sends its own value with the release form, under `plugins.spaces`. Its steps
 * record what they saw, for the test to read with `calls`.
 */

const { errors, z } = require('@strapi/utils');

const calls = { validatedIds: [], afterSave: [] };

module.exports = {
  actions: {
    register({ strapi }) {
      strapi.service('admin::form-extensions').unstable_addInputParams('release', {
        spaces: {
          schema: z.object({ space: z.string().min(1) }),
          validate({ values, entityId }) {
            calls.validatedIds.push(entityId ?? null);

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
    },

    calls() {
      return calls;
    },

    reset() {
      calls.validatedIds = [];
      calls.afterSave = [];
    },
  },
};
