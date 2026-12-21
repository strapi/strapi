'use strict';

/**
 * What the file form extensions test did with the Strapi of its process, in the server:
 * `registerSpaces` adds a plugin that sends its own values with the asset details drawer, under
 * `plugins.spaces`. Each step records what it saw; the assertions stay in the test, which reads
 * them with `calls`.
 */

const { errors, z } = require('@strapi/utils');

const emptyCalls = () => ({ validated: [], beforeSave: [], afterSave: [] });

let calls = emptyCalls();
// Errors afterSave throws after recording its call, one per call
let afterSaveFailures = [];

module.exports = {
  actions: {
    registerSpaces({ strapi }) {
      strapi.service('admin::form-extensions').unstable_addInputParams('upload-file', {
        spaces: {
          schema: z.object({ space: z.string().min(1) }),
          validate({ values, entityId, user, ability }) {
            calls.validated.push({
              values: values ?? null,
              entityId: entityId ?? null,
              userId: user.id,
              canUpdate: ability.can('plugin::upload.assets.update'),
            });

            if (values?.space === 'forbidden') {
              throw new errors.ValidationError('This space is not allowed');
            }
          },
          // The plugin checks the folder the file is saved in, which only beforeSave gets
          beforeSave({ values, data }) {
            calls.beforeSave.push({ values: values ?? null, fileInfo: data.fileInfo ?? null });

            if (values?.space === 'not-in-folder' && data.fileInfo?.folder != null) {
              throw new errors.ValidationError('A file in a folder follows its folder', {
                errors: [{ path: ['space'], message: 'Set by the folder' }],
              });
            }

            if (values?.space === 'missing-folder') {
              return { ...data, fileInfo: { ...data.fileInfo, folder: 999999 } };
            }

            return data;
          },
          async afterSave({ values, entityId }) {
            calls.afterSave.push({ values: values ?? null, entityId });

            const failure = afterSaveFailures.shift();
            if (failure) {
              throw new Error(failure.message);
            }
          },
        },
      });
    },

    calls() {
      return calls;
    },

    // Forgets the calls, and the afterSave errors still to throw
    reset() {
      calls = emptyCalls();
      afterSaveFailures = [];
    },

    // The next afterSave call throws this error
    failNextAfterSave(_, { message }) {
      afterSaveFailures.push({ message });
    },
  },
};
