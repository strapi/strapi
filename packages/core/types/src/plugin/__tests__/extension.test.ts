/**
 * Type-level regression tests for application plugin extensions
 * (`src/extensions/<plugin>/strapi-server`), compiled by `yarn test:ts` (tsc -p tsconfig.json).
 * Each block must compile; `@ts-expect-error` marks the shapes that must keep failing.
 */
import type { ContentApiRoutesFactory, env } from '@strapi/utils';

import type { Core, Plugin, Struct } from '../..';

type Assert<T extends true> = T;
type IsEqual<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

type ControllerFactory = (params: { strapi: Core.Strapi }) => Core.Controller;

// The users-permissions controllers and routes, as the docs example types them: `user` is an
// object and `auth` is a factory; the admin router is an object and the content API router is a
// `ContentApiRoutesFactory`.
type UsersPermissionsOptions = {
  controllers: {
    user: Core.Controller;
    auth: ControllerFactory;
  };
  routes: {
    admin: Core.RouterInput;
    'content-api': Plugin.ContentApiRoutesFactory;
  };
};

// The documented users-permissions extension compiles with the options of the plugin: read and
// add a controller action, push a route on the content API router with no narrowing and no
// `info`, and wrap a factory controller.
export const usersPermissionsExtension: Plugin.Extension<UsersPermissionsOptions> = (plugin) => {
  const me = plugin.controllers.user.me;
  me satisfies Core.ControllerHandler;

  plugin.controllers.user.myRegistrations = async (ctx) => {
    ctx.body = [];
  };

  plugin.routes['content-api'].routes.push({
    method: 'GET',
    path: '/users/me/registrations',
    handler: 'user.myRegistrations',
    config: { prefix: '' },
  });
  plugin.routes.admin.routes.push({ method: 'GET', path: '/settings', handler: 'settings.get' });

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

  const router = plugin.routes['content-api'];
  if (typeof router !== 'function') {
    // @ts-expect-error the content API router is always a function, so this branch never runs.
    router.routes.push({ method: 'GET', path: '/never', handler: 'user.me' });
  }

  return plugin;
};

// An async extension is allowed: the loader awaits it.
export const asyncExtension: Plugin.Extension = async (plugin) => plugin;

// @ts-expect-error the extension must return the plugin: Strapi replaces the plugin with it.
export const noReturnExtension: Plugin.Extension = (plugin) => {
  plugin.config.jwtManagement = 'refresh';
};

// `Extension` is the function type of `ExtensionPlugin`, with the same options.
true satisfies Assert<
  IsEqual<
    Parameters<Plugin.Extension<UsersPermissionsOptions>>[0],
    Plugin.ExtensionPlugin<UsersPermissionsOptions>
  >
>;

// By default a controller can be an object or a factory, so an action is not readable without
// the controllers option or a check.
export const defaultControllersExtension: Plugin.Extension = (plugin) => {
  // @ts-expect-error the controller may be a factory.
  plugin.controllers.auth.register = async () => {};

  const user = plugin.controllers.user;
  if (typeof user !== 'function') {
    user.myRegistrations = async () => {};
  }
  return plugin;
};

// By default the routes are any shape a plugin can hold (a plugin without routes holds `[]`, a
// plain factory has no `.routes`, the getter of a `createCoreRouter` router throws), so a push
// does not compile without the routes option.
export const defaultRoutesExtension: Plugin.Extension = (plugin) => {
  // @ts-expect-error the routes may be an array, and a router may have no `.routes`.
  plugin.routes['content-api'].routes.push({ method: 'GET', path: '/', handler: 'a.b' });

  const routes = plugin.routes;
  if (Array.isArray(routes) === false) {
    // @ts-expect-error even as routers by name, a router may be a plain factory with no `.routes`.
    routes['content-api'].routes.push({ method: 'GET', path: '/', handler: 'a.b' });
  }
  return plugin;
};

// Each shape a plugin can hold fits the default routes type.
declare const coreRouter: Core.CoreAPI.Router.Router;
declare const contentApiRouter: Plugin.ContentApiRoutesFactory;
declare const plainFactory: (params: { strapi: Core.Strapi }) => Core.RouterInput;
export const routeShapes: Plugin.ExtensionPlugin['routes'][] = [
  [],
  [{ method: 'GET', path: '/', handler: 'a.b' }],
  {
    admin: { type: 'admin', routes: [] },
    'content-api': contentApiRouter,
    factory: plainFactory,
    array: [{ method: 'GET', path: '/', handler: 'a.b' }],
    core: coreRouter,
  },
];

// A generic wrapper can pass an option as `undefined` explicitly: the member keeps its default
// instead of becoming `undefined`. A value that may be `undefined` keeps the value.
true satisfies Assert<
  IsEqual<
    Plugin.ExtensionPlugin<{ controllers: undefined; routes: undefined }>['controllers'],
    Plugin.ExtensionPlugin['controllers']
  >
>;
true satisfies Assert<
  IsEqual<
    Plugin.ExtensionPlugin<{ controllers: undefined; routes: undefined }>['routes'],
    Plugin.ExtensionPlugin['routes']
  >
>;
true satisfies Assert<
  IsEqual<
    Plugin.ExtensionPlugin<{
      controllers: UsersPermissionsOptions['controllers'] | undefined;
      routes: UsersPermissionsOptions['routes'] | undefined;
    }>,
    Plugin.ExtensionPlugin<UsersPermissionsOptions>
  >
>;
// Optional keys give the declared types, as required keys do.
true satisfies Assert<
  IsEqual<
    Plugin.ExtensionPlugin<{
      controllers?: UsersPermissionsOptions['controllers'];
      routes?: UsersPermissionsOptions['routes'];
    }>,
    Plugin.ExtensionPlugin<UsersPermissionsOptions>
  >
>;
true satisfies Assert<
  IsEqual<
    Plugin.ExtensionPlugin<{ routes?: UsersPermissionsOptions['routes'] }>['controllers'],
    Plugin.ExtensionPlugin['controllers']
  >
>;

// A wrapper that forwards its own optional options: `user` keeps the controllers option, and the
// route push compiles with the routes option.
type WrapperOptions = Partial<UsersPermissionsOptions>;
export const wrapExtension = (options: WrapperOptions): Plugin.Extension<WrapperOptions> => {
  return (plugin) => {
    plugin.routes['content-api'].routes.push({ method: 'GET', path: '/', handler: 'user.me' });
    plugin.controllers.user.me = async () => {};
    return options.routes === undefined ? plugin : plugin;
  };
};

// A wrapper that passes `undefined` explicitly keeps the defaults.
export const undefinedOptionsExtension: Plugin.Extension<{
  controllers: undefined;
  routes: undefined;
}> = (plugin) => {
  // @ts-expect-error the default controllers: the controller may be a factory.
  plugin.controllers.user.me = async () => {};
  // @ts-expect-error the default routes: a router may have no `.routes`.
  plugin.routes['content-api'].routes.push({ method: 'GET', path: '/', handler: 'user.me' });
  return plugin;
};

// The return type keeps the options: swapping the content API router for another shape fails with
// the narrowed routes option, and compiles when the option declares that shape.
declare const plainContentApiFactory: (params: { strapi: Core.Strapi }) => Core.RouterInput;
export const narrowedSwapExtension: Plugin.Extension<UsersPermissionsOptions> = (plugin) => {
  // @ts-expect-error the routes option declares a `ContentApiRoutesFactory`, not a plain factory.
  plugin.routes['content-api'] = plainContentApiFactory;
  // @ts-expect-error the routes option declares a `ContentApiRoutesFactory`, not a router object.
  plugin.routes['content-api'] = { type: 'content-api', routes: [] };
  return plugin;
};
export const unionSwapExtension: Plugin.Extension<{
  routes: {
    admin: Core.RouterInput;
    'content-api':
      | Core.RouterInput
      | Plugin.ContentApiRoutesFactory
      | ((params: { strapi: Core.Strapi }) => Core.RouterInput);
  };
}> = (plugin) => {
  plugin.routes['content-api'] = plainContentApiFactory;
  plugin.routes['content-api'] = { type: 'content-api', routes: [] };
  return plugin;
};

// A typo in a route field still fails.
export const typoExtension: Plugin.Extension<UsersPermissionsOptions> = (plugin) => {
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
export const methodExtension: Plugin.Extension<UsersPermissionsOptions> = (plugin) => {
  plugin.routes['content-api'].routes.push({
    // @ts-expect-error `FETCH` is not an HTTP method.
    method: 'FETCH',
    path: '/users/me/registrations',
    handler: 'user.myRegistrations',
  });
  return plugin;
};

// The content API router type is the type of what `createContentApiRoutesFactory` builds at
// runtime: a factory function that also exposes its routes.
true satisfies Assert<
  IsEqual<Plugin.ContentApiRoutesFactory, ContentApiRoutesFactory<Core.RouteInput[]>>
>;

// The routes option alone: plain router factories (as the plugin generator template writes them),
// one array of routes, or routers that are arrays of routes.
export const plainFactoryRoutesExtension: Plugin.Extension<{
  routes: Record<string, (params: { strapi: Core.Strapi }) => Core.RouterInput>;
}> = (plugin) => {
  const createContentApi = plugin.routes['content-api'];
  plugin.routes['content-api'] = ({ strapi }) => {
    const router = createContentApi({ strapi });
    return { ...router, routes: [...router.routes, { method: 'GET', path: '/', handler: 'a.b' }] };
  };
  return plugin;
};
export const routeArrayExtension: Plugin.Extension<{ routes: Core.RouteInput[] }> = (plugin) => {
  plugin.routes.push({ method: 'GET', path: '/', handler: 'a.b' });
  return plugin;
};
export const namedRouteArraysExtension: Plugin.Extension<{
  routes: Record<string, Core.RouteInput[]>;
}> = (plugin) => {
  plugin.routes.admin.push({ method: 'GET', path: '/', handler: 'a.b' });
  return plugin;
};

// @ts-expect-error the controllers type goes in the `controllers` option, not as the options.
export type ControllersAsOptions = Plugin.Extension<UsersPermissionsOptions['controllers']>;
// @ts-expect-error a controller must be an object of actions or a factory.
export type WrongControllers = Plugin.Extension<{ controllers: { user: string } }>;

// The extension runs after Strapi merged the user config, so `config` is the config object.
true satisfies Assert<IsEqual<Plugin.ExtensionPlugin['config'], Record<string, unknown>>>;

// The content types are as the plugin declares them: Strapi sets `uid`, `modelType` and
// `modelName`, and defaults `kind`, after the extension, so they are optional. The other schema
// members are kept.
export const contentTypesExtension: Plugin.Extension = (plugin) => {
  const schema = plugin.contentTypes.user.schema;
  // @ts-expect-error `uid` is not set yet when the extension runs.
  schema.uid satisfies string;
  // @ts-expect-error users-permissions declares no `kind`: Strapi defaults it after the extension.
  schema.kind satisfies Struct.ContentTypeKind;
  schema.uid satisfies string | undefined;
  schema.modelType satisfies 'contentType' | undefined;
  schema.modelName satisfies string | undefined;
  schema.kind satisfies Struct.ContentTypeKind | undefined;
  schema.info.singularName satisfies string;
  schema.attributes satisfies object;
  return plugin;
};

// `ExtensionPlugin` keeps the other `LoadedPlugin` members.
true satisfies Assert<IsEqual<Plugin.ExtensionPlugin['services'], Plugin.LoadedPlugin['services']>>;
true satisfies Assert<IsEqual<Plugin.ExtensionPlugin['register'], Plugin.LoadedPlugin['register']>>;
true satisfies Assert<
  IsEqual<Plugin.ExtensionPlugin['controllers'], Plugin.LoadedPlugin['controllers']>
>;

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
true satisfies Assert<
  IsEqual<Plugin.LoadedPlugin['contentTypes'], Record<string, { schema: Struct.ContentTypeSchema }>>
>;

// A router factory still fits `LoadedPlugin['routes']`.
export const routerFactory: Plugin.LoadedPlugin['routes'][string] = () => ({
  type: 'content-api',
  routes: [],
});
