/**
 * Type-level regression tests for application plugin extensions
 * (`src/extensions/<plugin>/strapi-server`), compiled by `yarn test:ts` (tsc -p tsconfig.json).
 * Each block must compile; `@ts-expect-error` marks the shapes that must keep failing.
 */
import type { ContentApiRoutesFactory } from '@strapi/utils';

import type { Core, Plugin } from '../..';

type Assert<T extends true> = T;
type IsEqual<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

// The documented users-permissions extension compiles unchanged: read a controller action and
// push a route on the content API router, with no narrowing and no `info`.
export const usersPermissionsExtension = (plugin: Plugin.Extension) => {
  const me = plugin.controllers.user.me;
  plugin.routes['content-api'].routes.push({
    method: 'GET',
    path: '/users/me/registrations',
    handler: 'user.myRegistrations',
    config: { prefix: '' },
  });
  // eslint-disable-next-line no-void -- kept as written in the documented snippet
  void me;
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

// The content API router type matches what `createContentApiRoutesFactory` builds at runtime: a
// factory function that also exposes its routes.
declare const builtRouter: ContentApiRoutesFactory<Core.RouteInput[]>;
builtRouter satisfies Plugin.ContentApiRouterFactory;

// An admin router stays a plain router object of input routes.
export const adminRouterExtension = (plugin: Plugin.Extension) => {
  const adminRouter = plugin.routes.admin;
  if (typeof adminRouter !== 'function') {
    adminRouter.routes.push({ method: 'GET', path: '/settings', handler: 'settings.get' });
  }
  return plugin;
};

// A plugin whose controllers are factories (e.g. upload) passes its controllers type.
export const uploadExtension = (
  plugin: Plugin.Extension<Record<string, (params: { strapi: Core.Strapi }) => Core.Controller>>
) => {
  const contentApi = plugin.controllers['content-api'];
  plugin.controllers['content-api'] = ({ strapi }) => ({ ...contentApi({ strapi }) });
  return plugin;
};

// `LoadedPlugin` keeps its members (https://github.com/strapi/strapi/pull/25298): a plugin may
// declare objects or factories. Keep these pins. Do not delete or rewrite them.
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

// A router factory still fits `LoadedPlugin['routes']`.
export const routerFactory: Plugin.LoadedPlugin['routes'][string] = () => ({
  type: 'content-api',
  routes: [],
});

// `Extension` keeps every other `LoadedPlugin` member as is.
true satisfies Assert<IsEqual<Plugin.Extension['services'], Plugin.LoadedPlugin['services']>>;
true satisfies Assert<IsEqual<Plugin.Extension['config'], Plugin.LoadedPlugin['config']>>;
