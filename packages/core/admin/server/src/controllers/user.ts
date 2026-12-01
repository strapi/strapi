import type { Context } from 'koa';

import { get, has, pick } from 'lodash';
import { errors } from '@strapi/utils';
import {
  validateUserCreationInput,
  validateUserUpdateInput,
  validateUsersDeleteInput,
} from '../validation/user';
import { parseRouteId } from '../utils/route-id';
import { getService } from '../utils';
import { normalizeEmail } from '../utils/normalize-email';
import {
  Create,
  DeleteMany,
  DeleteOne,
  FindAll,
  FindOne,
  Update,
} from '../../../shared/contracts/user';
import { AdminUser } from '../../../shared/contracts/shared';

const { ApplicationError } = errors;

export default {
  async create(ctx: Context) {
    const { data: body, save } = await getService('form-extensions').internal_prepare('user', {
      body: (ctx.request as Create.Request).body,
      user: ctx.state.user,
      ability: ctx.state.userAbility,
    });
    const cleanData = { ...body, email: get(body, `email`, ``).toLowerCase() };

    await validateUserCreationInput(cleanData);

    const attributes = pick(cleanData, [
      'firstname',
      'lastname',
      'email',
      'roles',
      'preferedLanguage',
    ]);

    const userAlreadyExists = await getService('user').exists({
      email: attributes.email,
    });

    if (userAlreadyExists) {
      throw new ApplicationError('Email already taken');
    }

    const createdUser = await save(
      () => getService('user').create(attributes),
      (created) => getService('user').deleteById(created.id)
    );

    const userInfo = getService('user').sanitizeUser(createdUser);

    // Note: We need to assign manually the registrationToken to the
    // final user payload so that it's not removed in the sanitation process.
    Object.assign(userInfo, { registrationToken: createdUser.registrationToken });

    // Send 201 created
    ctx.created({ data: userInfo } satisfies Create.Response);
  },

  async find(ctx: Context) {
    const userService = getService('user');

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: 'admin::user',
    });

    // Plugin list filters, read by the plugins that registered them
    const { plugins: _plugins, ...query } = ctx.query;

    await permissionsManager.validateQuery(query);
    const sanitizedQuery = await permissionsManager.sanitizeQuery(query);

    // @ts-expect-error update the service type
    const { results, pagination } = await userService.findPage(sanitizedQuery);

    ctx.body = {
      data: {
        results: results.map((user: AdminUser) => userService.sanitizeUser(user)),
        pagination,
      },
    } satisfies FindAll.Response;
  },

  async findOne(ctx: Context) {
    const { id } = ctx.params as FindOne.Params;

    const user = await getService('user').findOne(id);

    if (!user) {
      return ctx.notFound('User does not exist');
    }

    ctx.body = {
      data: getService('user').sanitizeUser(user as AdminUser),
    } as FindOne.Response;
  },

  async update(ctx: Context) {
    const id = parseRouteId((ctx.params as Update.Params).id);

    if (id === null || !(await getService('user').exists({ id }))) {
      return ctx.notFound('User does not exist');
    }

    const { data: body, save } = await getService('form-extensions').internal_prepare('user', {
      body: (ctx.request as Update.Request).body,
      user: ctx.state.user,
      ability: ctx.state.userAbility,
      entityId: id,
    });
    const data = normalizeEmail(body);

    await validateUserUpdateInput(data);

    if (has(data, 'email')) {
      const uniqueEmailCheck = await getService('user').exists({
        id: { $ne: id },
        email: data.email,
      });

      if (uniqueEmailCheck) {
        throw new ApplicationError('A user with this email address already exists');
      }
    }

    const updatedUser = await save(() => getService('user').updateById(id, data));

    if (!updatedUser) {
      return ctx.notFound('User does not exist');
    }

    ctx.body = {
      data: getService('user').sanitizeUser(updatedUser),
    } satisfies Update.Response;
  },

  async deleteOne(ctx: Context) {
    const { id } = ctx.params as DeleteOne.Params;
    const user = ctx.state.user as AdminUser | undefined;

    if (user && user.id === id) {
      throw new ApplicationError('You cannot delete your own user');
    }

    const deletedUser = await getService('user').deleteById(id);

    if (!deletedUser) {
      return ctx.notFound('User not found');
    }

    return ctx.deleted({
      data: getService('user').sanitizeUser(deletedUser),
    } satisfies DeleteOne.Response);
  },

  /**
   * Delete several users
   * @param ctx - koa context
   */
  async deleteMany(ctx: Context) {
    const { body } = ctx.request as DeleteMany.Request;
    const user = ctx.state.user as AdminUser | undefined;
    await validateUsersDeleteInput(body);
    const idsSet = new Set(body.ids);

    // Prevent self-deletion
    if (user && idsSet.has(user.id)) {
      throw new ApplicationError('You cannot delete your own user');
    }
    const users = await getService('user').deleteByIds(body.ids);

    const sanitizedUsers = users.map(getService('user').sanitizeUser);

    return ctx.deleted({
      data: sanitizedUsers,
    } satisfies DeleteMany.Response);
  },
};
