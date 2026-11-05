/**
 * Compile-only checks of a typed `src/extensions/users-permissions/strapi-server` file, run by
 * `extension-types.test.ts`. It imports the plugin as an application does, so it checks the built
 * declarations.
 */
import type { Context, Next } from 'koa';
import type usersPermissions from '@strapi/plugin-users-permissions/strapi-server';

type Plugin = ReturnType<typeof usersPermissions>;
type Expect<T extends true> = T;
type IsAny<T> = 0 extends 1 & T ? true : false;

// The plugin is typed: on `any`, every statement below compiles.
export type PluginIsTyped = Expect<IsAny<Plugin> extends false ? true : false>;

export default (plugin: Plugin) => {
  // Add an action.
  plugin.controllers.user.updateMe = async (ctx) => {
    ctx.body = { id: ctx.state.user.id };
  };

  // Wrap a stock action, with or without `next`.
  const { find: stockFind, findOne: stockFindOne, me: stockMe } = plugin.controllers.user;
  plugin.controllers.user.find = async (ctx) => {
    await stockFind(ctx);
    ctx.body = { data: ctx.body };
  };
  plugin.controllers.user.findOne = async (ctx, next) => {
    await stockFindOne(ctx, next);
    await next();
  };
  plugin.controllers.user.me = async (ctx: Context, next: Next) => stockMe(ctx, next);

  // The other controllers that keep the plain-object contract.
  plugin.controllers.role.archive = plugin.controllers.role.deleteRole;
  plugin.controllers.permissions.list = plugin.controllers.permissions.getPermissions;
  plugin.controllers.settings.list = plugin.controllers.settings.getAdvancedSettings;
  plugin.controllers.contentmanageruser.duplicate = plugin.controllers.contentmanageruser.create;

  // Push a content-api route.
  plugin.routes['content-api'].routes.push({
    method: 'PUT',
    path: '/users/me',
    handler: 'user.updateMe',
    config: { prefix: '' },
  });

  return plugin;
};
