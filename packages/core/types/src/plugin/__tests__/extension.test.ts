/**
 * Type-level regression tests for application plugin extensions
 * (`src/extensions/<plugin>/strapi-server`), compiled by `yarn test:ts` (tsc -p tsconfig.json).
 * Each block must compile; `@ts-expect-error` marks the shapes that must keep failing.
 */
import type { ContentApiRoutesFactory, env } from '@strapi/utils';

import type { Core, Plugin } from '../..';

type Assert<T extends true> = T;
type IsEqual<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

type ControllerFactory = (params: { strapi: Core.Strapi }) => Core.Controller;

// The users-permissions controllers that the extensions below use: `user` is an object and `auth`
// is a factory.
type UsersPermissionsControllers = {
  user: Core.Controller;
  auth: ControllerFactory;
};

// The documented users-permissions extension compiles once the argument has the plugin's
// controllers type: read a controller action and push a route on the content API router, with no
// narrowing and no `info`.
export const usersPermissionsExtension = (
  plugin: Plugin.Extension<{ controllers: UsersPermissionsControllers }>
) => {
  const me = plugin.controllers.user.me;
  plugin.routes['content-api'].routes.push({
    method: 'GET',
    path: '/users/me/registrations',
    handler: 'user.myRegistrations',
    config: { prefix: '' },
  });
  me satisfies Core.ControllerHandler;
  return plugin;
};

// The users-permissions routes, as the docs example types them: the admin router is an object and
// the content API router is a `ContentApiRoutesFactory`.
type UsersPermissionsRoutes = {
  admin: Core.RouterInput;
  'content-api': Plugin.ContentApiRoutesFactory;
};

// With the routes type of the plugin, the push compiles, and the `typeof` narrowing that skips the
// push at runtime fails to compile.
export const keyedRoutesExtension = (
  plugin: Plugin.Extension<{ routes: UsersPermissionsRoutes }>
) => {
  plugin.routes['content-api'].routes.push({
    method: 'GET',
    path: '/users/me/registrations',
    handler: 'user.myRegistrations',
    config: { prefix: '' },
  });
  plugin.routes.admin.routes.push({ method: 'GET', path: '/settings', handler: 'settings.get' });

  const router = plugin.routes['content-api'];
  if (typeof router !== 'function') {
    // @ts-expect-error the content API router is always a function, so this branch never runs.
    router.routes.push({ method: 'GET', path: '/never', handler: 'user.me' });
  }
  return plugin;
};

// An action on a factory controller is changed by wrapping the factory.
export const factoryControllerExtension = (
  plugin: Plugin.Extension<{ controllers: UsersPermissionsControllers }>
) => {
  plugin.controllers.user.myRegistrations = async (ctx) => {
    ctx.body = [];
  };

  const createAuth = plugin.controllers.auth;
  plugin.controllers.auth = ({ strapi }) => {
    const auth = createAuth({ strapi });
    return {
      ...auth,
      async register(ctx, next) {
        return auth.register(ctx, next);
      },
    };
  };

  // @ts-expect-error `auth` is a factory: Strapi never reads an action set on the function.
  plugin.controllers.auth.register = async () => {};

  return plugin;
};

// By default a controller can be an object or a factory, so an action is not readable without
// the plugin's controllers type or a check.
export const defaultControllersExtension = (plugin: Plugin.Extension) => {
  // @ts-expect-error the controller may be a factory.
  plugin.controllers.auth.register = async () => {};

  const user = plugin.controllers.user;
  if (typeof user === 'function') {
    return plugin;
  }
  user.myRegistrations = async () => {};
  return plugin;
};

// A typo in a route field still fails.
export const typoExtension = (plugin: Plugin.Extension) => {
  plugin.routes['content-api'].routes.push({
    method: 'GET',
    path: '/users/me/registrations',
    handler: 'user.myRegistrations',
    // @ts-expect-error `confg` is not a route field.
    confg: { prefix: '' },
  });
  return plugin;
};

// An unknown HTTP method still fails.
export const methodExtension = (plugin: Plugin.Extension) => {
  plugin.routes['content-api'].routes.push({
    // @ts-expect-error `FETCH` is not an HTTP method.
    method: 'FETCH',
    path: '/users/me/registrations',
    handler: 'user.myRegistrations',
  });
  return plugin;
};

// The admin router, a router object, also takes input routes.
export const adminRouterExtension = (plugin: Plugin.Extension) => {
  plugin.routes.admin.routes.push({ method: 'GET', path: '/settings', handler: 'settings.get' });
  return plugin;
};

// The content API router type is the type of what `createContentApiRoutesFactory` builds at
// runtime: a factory function that also exposes its routes.
true satisfies Assert<
  IsEqual<Plugin.ContentApiRoutesFactory, ContentApiRoutesFactory<Core.RouteInput[]>>
>;

// A plugin whose routers are plain factories, as the plugin generator template writes them, or
// whose routes are one array, passes its routes type alone.
export const plainFactoryRoutesExtension = (
  plugin: Plugin.Extension<{
    routes: Record<string, (params: { strapi: Core.Strapi }) => Core.RouterInput>;
  }>
) => {
  const createContentApi = plugin.routes['content-api'];
  plugin.routes['content-api'] = ({ strapi }) => {
    const router = createContentApi({ strapi });
    return { ...router, routes: [...router.routes, { method: 'GET', path: '/', handler: 'a.b' }] };
  };
  return plugin;
};
export const routeArrayExtension = (plugin: Plugin.Extension<{ routes: Core.RouteInput[] }>) => {
  plugin.routes.push({ method: 'GET', path: '/', handler: 'a.b' });
  return plugin;
};

// Both options together, and a shape that is not an option fails.
export const bothOptionsExtension = (
  plugin: Plugin.Extension<{
    controllers: UsersPermissionsControllers;
    routes: UsersPermissionsRoutes;
  }>
) => {
  plugin.controllers.user.myRegistrations = async () => {};
  plugin.routes.admin.routes.push({ method: 'GET', path: '/settings', handler: 'settings.get' });
  return plugin;
};
// @ts-expect-error the controllers type goes in the `controllers` option, not as the options.
export type ControllersAsOptions = Plugin.Extension<UsersPermissionsControllers>;
// @ts-expect-error a controller must be an object of actions or a factory.
export type WrongControllers = Plugin.Extension<{ controllers: { user: string } }>;

// The extension runs after Strapi merged the user config, so `config` is the config object.
true satisfies Assert<IsEqual<Plugin.Extension['config'], Record<string, unknown>>>;

// The content types are as the plugin declares them: Strapi sets `uid`, `modelType` and
// `modelName` after the extension, so they are optional. The other schema members are kept.
export const contentTypesExtension = (plugin: Plugin.Extension) => {
  const schema = plugin.contentTypes.user.schema;
  // @ts-expect-error `uid` is not set yet when the extension runs.
  schema.uid satisfies string;
  schema.uid satisfies string | undefined;
  schema.modelType satisfies 'contentType' | undefined;
  schema.modelName satisfies string | undefined;
  schema.info.singularName satisfies string;
  schema.attributes satisfies object;
  return plugin;
};

// `Extension` keeps the other `LoadedPlugin` members.
true satisfies Assert<IsEqual<Plugin.Extension['services'], Plugin.LoadedPlugin['services']>>;
true satisfies Assert<IsEqual<Plugin.Extension['register'], Plugin.LoadedPlugin['register']>>;
true satisfies Assert<IsEqual<Plugin.Extension['controllers'], Plugin.LoadedPlugin['controllers']>>;

// `LoadedPlugin` declares objects or factories (https://github.com/strapi/strapi/pull/25298).
// Apps and plugins read and assign these members, so a change to them is a breaking change.
type FactoryOf<T> = T | ((params: { strapi: Core.Strapi }) => T);
true satisfies Assert<
  IsEqual<Plugin.LoadedPlugin['routes'], Record<string, FactoryOf<Core.Router>>>
>;
true satisfies Assert<
  IsEqual<Plugin.LoadedPlugin['controllers'], Record<string, FactoryOf<Core.Controller>>>
>;
true satisfies Assert<
  IsEqual<Plugin.LoadedPlugin['services'], Record<string, FactoryOf<Core.Service>>>
>;
true satisfies Assert<
  IsEqual<
    Plugin.LoadedPlugin['config'],
    {
      default: Record<string, unknown> | ((opts: { env: typeof env }) => Record<string, unknown>);
      validator: (config: Record<string, unknown>) => void;
    }
  >
>;

// A router factory still fits `LoadedPlugin['routes']`.
export const routerFactory: Plugin.LoadedPlugin['routes'][string] = () => ({
  type: 'content-api',
  routes: [],
});
