import type { Context } from 'koa';
import type { Data } from '@strapi/types';

import {
  validateRoleCreateInput,
  validateRoleDeleteInput,
  validateRolesDeleteInput,
} from '../validation/role';
import { getService } from '../utils';

export default {
  /**
   * Create a new role
   * @param {KoaContext} ctx - koa context
   */
  async create(ctx: Context) {
    const { data: body, save } = await getService('form-extensions').internal_prepare('role', {
      body: ctx.request.body,
      user: ctx.state.user,
      ability: ctx.state.userAbility,
    });
    await validateRoleCreateInput(body);

    const roleService = getService('role');

    const role = await save(
      () => roleService.create(body),
      (created: { id: Data.ID }) => roleService.deleteByIds([created.id])
    );
    const sanitizedRole = roleService.sanitizeRole(role);

    ctx.created({ data: sanitizedRole });
  },

  /**
   * Delete a role
   * @param {KoaContext} ctx - koa context
   */
  async deleteOne(ctx: Context) {
    const { id } = ctx.params;

    await validateRoleDeleteInput(id);

    const roleService = getService('role');

    await getService('form-extensions').internal_assertNotReadOnly(
      'role',
      await roleService.find({ id }, []),
      { user: ctx.state.user, ability: ctx.state.userAbility }
    );

    const roles = await roleService.deleteByIds([id]);

    const sanitizedRole =
      roles.map((role: Parameters<typeof roleService.sanitizeRole>[0]) =>
        roleService.sanitizeRole(role)
      )[0] || null;

    return ctx.deleted({
      data: sanitizedRole,
    });
  },

  /**
   * delete several roles
   * @param {KoaContext} ctx - koa context
   */
  async deleteMany(ctx: Context) {
    const { body } = ctx.request;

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
    });
  },
};
