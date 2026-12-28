'use strict';

/**
 * A plugin that sends its own values with the role, user and API token forms, under
 * `plugins.spaces`. Its steps record what they saw, for the test to read with `calls`.
 */

const { errors, z } = require('@strapi/utils');

const NAMES = ['afterSave', 'validatedIds', 'validatedRequests'];

// The entityId each validate step gets, what the request may do and who sends it, and what each
// afterSave step gets
const calls = { afterSave: [], validatedIds: [], validatedRequests: [] };
// Errors afterSave throws after recording its call, one per call
let afterSaveFailures = [];
// The role a user holds in another place, which the plugin keeps on save
let keptRoleId;

const otherErrors = {
  'policy-error': errors.PolicyError,
  'not-found-error': errors.NotFoundError,
  'forbidden-error': errors.ForbiddenError,
  'application-error': errors.ApplicationError,
};

const spacesParam = {
  schema: z.object({ space: z.string().min(1) }),
  validate({ values, entityId, ability, user }) {
    calls.validatedIds.push(entityId ?? null);
    calls.validatedRequests.push({
      userId: user.id,
      canUpdateRoles: ability.can('admin::roles.update'),
      canCreateUsers: ability.can('admin::users.create'),
    });

    if (values?.space === 'forbidden') {
      throw new errors.ValidationError('This space is not allowed');
    }

    // Other errors answer as they do anywhere in Strapi
    const OtherError = otherErrors[values?.space];
    if (OtherError) {
      throw new OtherError(`Refused with ${values?.space}`);
    }

    // A field error the plugin sets itself, at a path named like a core field
    if (values?.space === 'own-path') {
      throw new errors.ValidationError('This name is not allowed in the space', {
        errors: [{ path: ['name'], message: 'Not allowed', name: 'ValidationError' }],
      });
    }
  },
  async afterSave({ entityId, values }) {
    calls.afterSave.push({ entityId, values: values ?? null });

    const failure = afterSaveFailures.shift();
    if (failure) {
      throw failure.name === 'ValidationError'
        ? new errors.ValidationError(failure.message)
        : new Error(failure.message);
    }
  },
};

// Every form's beforeSave refuses this value with a ValidationError without field errors
const refuseBeforeSave = (values) => {
  if (values?.space === 'refused-before-save') {
    throw new errors.ValidationError('Refused before save');
  }
};

module.exports = {
  actions: {
    register({ strapi }, { prefix }) {
      const formExtensions = strapi.service('admin::form-extensions');

      formExtensions.unstable_addInputParams('role', {
        spaces: {
          ...spacesParam,
          beforeSave({ values, data }) {
            refuseBeforeSave(values);

            return values?.space === 'bad-name' ? { ...data, name: '' } : data;
          },
        },
      });
      formExtensions.unstable_addInputParams('user', {
        spaces: {
          ...spacesParam,
          // A plugin can change the core values before core checks and saves them
          beforeSave({ values, data }) {
            refuseBeforeSave(values);

            if (values?.space === 'bad-email') {
              return { ...data, email: 'not an email' };
            }

            return Array.isArray(data.roles)
              ? { ...data, roles: [...data.roles, keptRoleId] }
              : data;
          },
        },
      });
      formExtensions.unstable_addInputParams('content-api-token', {
        spaces: {
          ...spacesParam,
          beforeSave({ values, data }) {
            refuseBeforeSave(values);

            if (values?.space === 'padded') {
              return { ...data, name: `  ${prefix}_padded_token  ` };
            }

            if (values?.space === 'padded-create') {
              return { ...data, name: `  ${prefix}_padded_create  ` };
            }

            return values?.space === 'bad-type' ? { ...data, type: 'nope' } : data;
          },
        },
      });
    },

    setKeptRoleId(_, { id }) {
      keptRoleId = id;
    },

    calls() {
      return calls;
    },

    // Forgets the calls of these steps, and the afterSave errors still to throw
    reset(_, { names = NAMES } = {}) {
      for (const name of names) {
        calls[name] = [];
      }

      if (names.includes('afterSave')) {
        afterSaveFailures = [];
      }
    },

    // The next afterSave call throws this error
    failNextAfterSave(_, { name, message }) {
      afterSaveFailures.push({ name, message });
    },
  },
};
