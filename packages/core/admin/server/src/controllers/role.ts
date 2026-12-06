import type { Context } from 'koa';
import { errors } from '@strapi/utils';
import {
  validateRoleUpdateInput,
  validateRoleCreateInput,
  validateRoleDeleteInput,
  validateRolesDeleteInput,
} from '../validation/role';
import { validatedUpdatePermissionsInput } from '../validation/permission';
import constants from '../services/constants';
import { parseRouteId } from '../utils/route-id';
import { getService } from '../utils';
import type {
  Create,
  FindRoles,
  FindRole,
  Update,
  GetPermissions,
  UpdatePermissions,
  Delete,
  BatchDelete,
} from '../../../shared/contracts/roles';
import { AdminRole } from '../../../shared/contracts/shared';
import { getCeilingRequester } from '../services/permission/ceiling-requester';

const { ApplicationError, ForbiddenError } = errors;
const { SUPER_ADMIN_CODE } = constants;

export default {
  /**
   * Create a new role
   * @param {KoaContext} ctx - koa context
   */
  async create(ctx: Context) {
    const { data: body, save } = await getService('form-extensions').internal_prepare('role', {
      body: (ctx.request as Create.Request).body,
      user: ctx.state.user,
      ability: ctx.state.userAbility,
    });
    await validateRoleCreateInput(body);

    const roleService = getService('role');

    const role = await save(
      () => roleService.create(body),
      (created) => roleService.deleteByIds([created.id])
    );
    const sanitizedRole = roleService.sanitizeRole(role) as Omit<AdminRole, 'users' | 'permission'>;

    ctx.created({ data: sanitizedRole } satisfies Create.Response);
  },

  /**
   * Returns on role by id
   * @param {KoaContext} ctx - koa context
   */
  async findOne(ctx: Context) {
    const { id } = ctx.params as FindRole.Request['params'];
    const role = await getService('role').findOneWithUsersCount({ id });

    if (!role) {
      return ctx.notFound('role.notFound');
    }

    const [data] = await getService('form-extensions').internal_markReadOnly('role', [role], {
      user: ctx.state.user,
      ability: ctx.state.userAbility,
    });

    ctx.body = {
      data,
    } satisfies FindRole.Response;
  },

  /**
   * Returns every roles
   * @param {KoaContext} ctx - koa context
   */
  async findAll(ctx: Context) {
    // Plugin list filters, read by the plugins that registered them
    const { plugins: _plugins, ...query } = (ctx.request as FindRoles.Request).query;

    const permissionsManager = getService('permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: 'admin::role',
    });

    await permissionsManager.validateQuery(query);
    const sanitizedQuery = await permissionsManager.sanitizeQuery(query);

    const roles = await getService('role').findAllWithUsersCount(sanitizedQuery);

    ctx.body = {
      data: await getService('form-extensions').internal_markReadOnly('role', roles, {
        user: ctx.state.user,
        ability: ctx.state.userAbility,
      }),
    } satisfies FindRoles.Response;
  },

  /**
   * Updates a role by id
   * @param {KoaContext} ctx - koa context
   */
  async update(ctx: Context) {
    const id = parseRouteId((ctx.params as Update.Request['params']).id);
    const roleService = getService('role');

    const role = id === null ? null : await roleService.findOne({ id });

    if (id === null || !role) {
      return ctx.notFound('role.notFound');
    }

    if (role.code === SUPER_ADMIN_CODE) {
      throw new ApplicationError("Super admin can't be edited.");
    }

    await getService('form-extensions').internal_assertNotReadOnly('role', [role], {
      user: ctx.state.user,
      ability: ctx.state.userAbility,
    });

    const { data: body, save } = await getService('form-extensions').internal_prepare('role', {
      body: (ctx.request as Omit<Update.Request, 'params'>).body,
      user: ctx.state.user,
      ability: ctx.state.userAbility,
      entityId: id,
    });

    await validateRoleUpdateInput(body);

    const updatedRole = await save(() => roleService.update({ id }, body));
    const sanitizedRole = roleService.sanitizeRole(updatedRole) as Omit<
      AdminRole,
      'users' | 'permission'
    >;

    ctx.body = {
      data: sanitizedRole,
    } satisfies Update.Response;
  },

  /**
   * Returns the permissions assigned to a role
   * @param {KoaContext} ctx - koa context
   */
  async getPermissions(ctx: Context) {
    const { id } = ctx.params as GetPermissions.Request['params'];

    const roleService = getService('role');
    const permissionService = getService('permission');

    const role = await roleService.findOne({ id });

    if (!role) {
      return ctx.notFound('role.notFound');
    }

    const permissions = await permissionService.findMany({ where: { role: { id: role.id } } });

    const sanitizedPermissions = permissions.map(permissionService.sanitizePermission);

    ctx.body = {
      // @ts-expect-error - transform response type to sanitized permission
      data: sanitizedPermissions,
    } satisfies GetPermissions.Response;
  },

  /**
   * Updates the permissions assigned to a role
   * @param {KoaContext} ctx - koa context
   */
  async updatePermissions(ctx: Context) {
    const { id } = ctx.params as UpdatePermissions.Request['params'];
    const { body: input } = ctx.request as Omit<UpdatePermissions.Request, 'params'>;

    const roleService = getService('role');
    const permissionService = getService('permission');

    const role = await roleService.findOne({ id });

    if (!role) {
      return ctx.notFound('role.notFound');
    }

    if (role.code === SUPER_ADMIN_CODE) {
      throw new ApplicationError("Super admin permissions can't be edited.");
    }

    await getService('form-extensions').internal_assertNotReadOnly('role', [role], {
      user: ctx.state.user,
      ability: ctx.state.userAbility,
    });

    await validatedUpdatePermissionsInput(input);

    const normalizedPermissions = (await roleService.hooks.willValidateUpdatePermissions.call(
      input.permissions
    )) as typeof input.permissions;

    let permissionsToStore: typeof input.permissions;

    try {
      permissionsToStore = (await roleService.checkPermissionsCeiling(
        getCeilingRequester(ctx),
        role.id,
        normalizedPermissions
      )) as typeof input.permissions;
    } catch (error) {
      // A ForbiddenError thrown from a controller is turned into a bare 403 by the auth
      // middleware, so respond here to keep the message and the rejected permissions.
      if (error instanceof ForbiddenError) {
        return ctx.forbidden(error.message, error.details);
      }

      throw error;
    }

    const permissions = await roleService.assignPermissions(role.id, permissionsToStore);

    const sanitizedPermissions = permissions.map(permissionService.sanitizePermission);

    ctx.body = {
      data: sanitizedPermissions,
    } satisfies UpdatePermissions.Response;
  },

  /**
   * Delete a role
   * @param {KoaContext} ctx - koa context
   */
  async deleteOne(ctx: Context) {
    const { id } = ctx.params as Delete.Request['params'];

    await validateRoleDeleteInput(id);

    const roleService = getService('role');

    await getService('form-extensions').internal_assertNotReadOnly(
      'role',
      await roleService.find({ id }, []),
      { user: ctx.state.user, ability: ctx.state.userAbility }
    );

    const roles = await roleService.deleteByIds([id]);

    const sanitizedRole = roles.map((role) => roleService.sanitizeRole(role))[0] || null;

    return ctx.deleted({
      data: sanitizedRole,
    } satisfies Delete.Response);
  },

  /**
   * delete several roles
   * @param {KoaContext} ctx - koa context
   */
  async deleteMany(ctx: Context) {
    const { body } = ctx.request as BatchDelete.Request;

    await validateRolesDeleteInput(body);

    const roleService = getService('role');

    await getService('form-extensions').internal_assertNotReadOnly(
      'role',
      await roleService.find({ id: { $in: body.ids } }, []),
      { user: ctx.state.user, ability: ctx.state.userAbility }
    );

    const roles = await roleService.deleteByIds(body.ids);
    const sanitizedRoles = roles.map(roleService.sanitizeRole);

    return ctx.deleted({
      data: sanitizedRoles,
    } satisfies BatchDelete.Response);
  },
};
