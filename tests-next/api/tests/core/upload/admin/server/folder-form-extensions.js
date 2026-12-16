'use strict';

/**
 * What the folder form extensions test did with the Strapi of its process, in the server:
 *
 * - a file `beforeCreate` subscriber that records the `copyOf` each upload sends (from the
 *   bootstrap, so it sees every upload);
 * - `registerSpaces`: a plugin that sends its own values with the folder form, under
 *   `plugins.spaces`, and a folder `beforeCreate` subscriber that saves a value of the plugin in
 *   the folder's insert.
 *
 * Each step records what it saw; the assertions stay in the test, which reads them with `calls`.
 */

const { errors, z } = require('@strapi/utils');

const FOLDER_UID = 'plugin::upload.folder';
const FILE_UID = 'plugin::upload.file';

const emptyCalls = () => ({ copyOf: [], afterSave: [], validated: [], steps: [] });

let calls = emptyCalls();
// Errors afterSave throws after recording its call, one per call
let afterSaveFailures = [];

const requestOf = (strapi, method, path) => {
  const request = strapi.requestContext.get()?.request;

  return request?.method === method && request.path === path ? request : undefined;
};

module.exports = {
  bootstrap({ strapi }) {
    strapi.db.lifecycles.subscribe({
      models: [FILE_UID],
      beforeCreate() {
        // Core checks copyOf on this route only
        const request = requestOf(strapi, 'POST', '/upload/files');
        if (!request) {
          return;
        }

        const raw = request.body?.fileInfo;
        const fileInfo = typeof raw === 'string' ? JSON.parse(raw) : raw;
        // `{ value }`: a missing copyOf comes back as `{}`, apart from `{ value: null }`
        calls.copyOf.push({ value: fileInfo?.copyOf });
      },
    });
  },

  actions: {
    registerSpaces({ strapi }) {
      strapi.service('admin::form-extensions').unstable_addInputParams('upload-folder', {
        spaces: {
          schema: z.object({ space: z.string().min(1) }),
          validate({ values, entityId, user, ability }) {
            calls.validated.push({
              values: values ?? null,
              entityId: entityId ?? null,
              userId: user.id,
              canRead: ability.can('plugin::upload.read'),
            });

            if (values?.space === 'forbidden') {
              throw new errors.ValidationError('This space is not allowed');
            }
          },
          // The plugin checks the parent folder, which only beforeSave gets
          beforeSave({ values, data }) {
            calls.steps.push('beforeSave');

            if (values?.space === 'not-in-parent' && data.parent != null) {
              throw new errors.ValidationError('Subfolders follow their top-level folder', {
                errors: [{ path: ['space'], message: 'Inherited from the parent folder' }],
              });
            }

            return values?.space === 'bad-name' ? { ...data, name: 'a/b' } : data;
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

      // How a plugin saves its own value in the folder's insert: `beforeSave` only changes core
      // values
      strapi.db.lifecycles.subscribe({
        models: [FOLDER_UID],
        beforeCreate(event) {
          const request = requestOf(strapi, 'POST', '/upload/folders');
          if (!request) {
            return;
          }

          calls.steps.push('beforeCreate');
          if (request.body?.plugins?.spaces?.space === 'stamped') {
            event.params.data.name = `${event.params.data.name}_stamped`;
          }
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
