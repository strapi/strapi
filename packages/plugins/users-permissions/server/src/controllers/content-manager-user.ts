import type { Context } from 'koa';
import type { Core, UID } from '@strapi/types';
import _ from 'lodash';
import { contentTypes as contentTypesUtils, errors } from '@strapi/utils';
import type { PluginContext, AdvancedSettings } from '../types';
import { createExtensibleController } from './create-extensible-controller';
import { validateCreateUserBody, validateUpdateUserBody } from './validation/user';

const { ApplicationError, NotFoundError, ForbiddenError } = errors;

const { UPDATED_BY_ATTRIBUTE, CREATED_BY_ATTRIBUTE } = contentTypesUtils.constants;

const userModel = 'plugin::users-permissions.user';
const ACTIONS = {
  read: 'plugin::content-manager.explorer.read',
  create: 'plugin::content-manager.explorer.create',
  edit: 'plugin::content-manager.explorer.update',
  delete: 'plugin::content-manager.explorer.delete',
};

const findEntityAndCheckPermissions = async (
  strapi: Core.Strapi,
  ability: Context['state']['userAbility'],
  action: string,
  model: UID.ContentType,
  id: string
) => {
  const doc = await strapi.service('plugin::content-manager.document-manager').findOne(id, model, {
    populate: [`${CREATED_BY_ATTRIBUTE}.roles`],
  });

  if (_.isNil(doc)) {
    throw new NotFoundError();
  }

  const pm = strapi
    .service('admin::permission')
    .createPermissionsManager({ ability, action, model });

  if (pm.ability.cannot(pm.action, pm.toSubject(doc))) {
    throw new ForbiddenError();
  }

  const docWithoutCreatorRoles = _.omit(doc, `${CREATED_BY_ATTRIBUTE}.roles`);

  return { pm, doc: docWithoutCreatorRoles };
};

/**
 * Sanitizes a user returned to the admin with the content manager read permissions, which also
 * sanitize the entries related to the user with their own content type's read permissions.
 */
const sanitizeOutput = (
  strapi: Core.Strapi,
  userAbility: Context['state']['userAbility'],
  data: unknown
) =>
  strapi
    .plugin('content-manager')
    .service('permission-checker')
    .create({ userAbility, model: userModel })
    .sanitizeOutput(data);

/** Create controller actions for this Strapi instance. */
export default createExtensibleController(({ strapi }: PluginContext) => ({
  /**
   * Create a/an user record.
   * @return {Object}
   */
  async create(ctx: Context) {
    const { body } = ctx.request;
    const { user: admin, userAbility } = ctx.state;

    const { email, username } = body;

    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.create,
      model: userModel,
    });

    if (!pm.isAllowed) {
      return ctx.forbidden();
    }

    const sanitizedBody = await pm.pickPermittedFieldsOf(body, { subject: userModel });

    const advanced = (await strapi
      .store({ type: 'plugin', name: 'users-permissions', key: 'advanced' })
      .get()) as AdvancedSettings;

    await validateCreateUserBody(ctx.request.body);

    const userWithSameUsername = await strapi.db
      .query('plugin::users-permissions.user')
      .findOne({ where: { username } });

    if (userWithSameUsername) {
      throw new ApplicationError('Username already taken');
    }

    if (advanced.unique_email) {
      const userWithSameEmail = await strapi.db
        .query('plugin::users-permissions.user')
        .findOne({ where: { email: email.toLowerCase() } });

      if (userWithSameEmail) {
        throw new ApplicationError('Email already taken');
      }
    }

    const user = {
      ...sanitizedBody,
      provider: 'local',
      [CREATED_BY_ATTRIBUTE]: admin.id,
      [UPDATED_BY_ATTRIBUTE]: admin.id,
    };

    user.email = String(user.email ?? '').toLowerCase();

    try {
      const data = await strapi
        .service('plugin::content-manager.document-manager')
        .create(userModel, { data: user });

      const sanitizedData = await sanitizeOutput(strapi, userAbility, data);

      ctx.created(sanitizedData);
    } catch (error) {
      throw new ApplicationError(error instanceof Error ? error.message : undefined);
    }
  },
  /**
   * Update a/an user record.
   * @return {Object}
   */

  async update(ctx: Context) {
    const { id: documentId } = ctx.params;
    const { body } = ctx.request;
    const { user: admin, userAbility } = ctx.state;

    const advancedConfigs = (await strapi
      .store({ type: 'plugin', name: 'users-permissions', key: 'advanced' })
      .get()) as AdvancedSettings;

    const { email, username, password } = body;

    const { pm, doc } = await findEntityAndCheckPermissions(
      strapi,
      userAbility,
      ACTIONS.edit,
      userModel,
      documentId
    );

    const user = doc;

    await validateUpdateUserBody(ctx.request.body);

    if (_.has(body, 'password') && (password == null || password === '')) {
      delete body.password;
    }

    if (_.has(body, 'username')) {
      const userWithSameUsername = await strapi.db
        .query('plugin::users-permissions.user')
        .findOne({ where: { username } });

      if (userWithSameUsername && _.toString(userWithSameUsername.id) !== _.toString(user.id)) {
        throw new ApplicationError('Username already taken');
      }
    }

    if (_.has(body, 'email') && advancedConfigs.unique_email) {
      const userWithSameEmail = await strapi.db
        .query('plugin::users-permissions.user')
        .findOne({ where: { email: String(email ?? '').toLowerCase() } });

      if (userWithSameEmail && _.toString(userWithSameEmail.id) !== _.toString(user.id)) {
        throw new ApplicationError('Email already taken');
      }

      body.email = String(body.email ?? '').toLowerCase();
    }

    const sanitizedData = await pm.pickPermittedFieldsOf(body, { subject: pm.toSubject(user) });
    const updateData = _.omit({ ...sanitizedData, updatedBy: admin.id }, 'createdBy');

    const data = await strapi
      .service('plugin::content-manager.document-manager')
      .update(documentId, userModel, {
        data: updateData,
      });

    ctx.body = await sanitizeOutput(strapi, userAbility, data);
  },
}));
