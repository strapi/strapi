import { env } from '@strapi/utils';
import type { ContentApiRoutesFactory } from '@strapi/utils';

import type {
  Strapi,
  Router,
  RouterConfig,
  RouterInput,
  RouteInput,
  Controller,
  Service,
  Policy,
  Middleware,
} from '../core';
import type { ContentTypeSchema } from '../struct';
import type { Schemas } from '../schema';
import type * as Public from '../public';
import type * as UID from '../uid';
import type { Constants, Extends, Or, Not } from '../utils';

export type IsEnabled<
  TName extends keyof any,
  TSchemaUID extends UID.Schema,
> = TName extends keyof Public.PluginActivation
  ? // Only if the plugin is enabled
    Public.PluginActivation[TName] extends infer TRule
    ? Or<
        // Either if the schema definitions are still generic
        Not<Constants.AreSchemaRegistriesExtended>,
        // Or if the plugin is defined/enabled in the given schema
        Extends<Schemas[TSchemaUID]['pluginOptions'], { [key in TName]: TRule }>
      >
    : false
  : false;

type Factory<T> = T | ((params: { strapi: Strapi }) => T);

export type LoadedPlugin = {
  config: {
    default: Record<string, unknown> | ((opts: { env: typeof env }) => Record<string, unknown>);
    validator: (config: Record<string, unknown>) => void;
  };
  bootstrap: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  destroy: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  register: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  routes: Record<string, Factory<Router>>;
  controllers: Record<string, Factory<Controller>>;
  services: Record<string, Factory<Service>>;
  policies: Record<string, Policy>;
  middlewares: Record<string, Middleware>;
  contentTypes: Record<string, { schema: ContentTypeSchema }>;
};

/**
 * The content API router of a plugin built with `createContentApiRoutesFactory` (`@strapi/utils`),
 * e.g. `plugin.routes['content-api']` of users-permissions, upload, i18n, email and
 * content-type-builder.
 *
 * It is a factory function that Strapi calls when it registers the routes. It also exposes the
 * routes it returns as `.routes`, so an extension can add a route with
 * `plugin.routes['content-api'].routes.push(route)`. Strapi fills the `info` of each route.
 */
export type ContentApiRouterFactory = ContentApiRoutesFactory<RouteInput[]>;

/**
 * The plugin that Strapi passes to an application extension, `src/extensions/<plugin>/strapi-server`,
 * and that the extension returns.
 *
 * It differs from `LoadedPlugin` in three members:
 * - `config` is the merged plugin config: Strapi applies the user config before it runs the
 *   extension.
 * - each router holds input routes (`info` optional). By default a router is a router object or a
 *   `ContentApiRouterFactory`, so `plugin.routes['content-api'].routes.push(route)` compiles.
 * - `controllers` is a type argument. By default each controller is an object of actions or a
 *   factory that returns one, as in `LoadedPlugin`: a plugin can mix both (e.g. in
 *   users-permissions, `user` is an object and `auth` is a factory). Pass the controllers type of
 *   the plugin to read or change an action without narrowing.
 *
 * Do not narrow a router with `typeof router !== 'function'` before you push a route: the content
 * API router of a core plugin is a function (`ContentApiRouterFactory`), so that branch never runs
 * and the route is not added.
 *
 * @example
 * ```ts
 * import type { Core, Plugin } from '@strapi/strapi';
 *
 * type UsersPermissionsControllers = {
 *   user: Core.Controller;
 *   auth: (params: { strapi: Core.Strapi }) => Core.Controller;
 * };
 *
 * export default (plugin: Plugin.Extension<UsersPermissionsControllers>) => {
 *   // `user` is an object: add or replace an action on it
 *   plugin.controllers.user.myRegistrations = async (ctx) => {
 *     ctx.body = [];
 *   };
 *
 *   plugin.routes['content-api'].routes.push({
 *     method: 'GET',
 *     path: '/users/me/registrations',
 *     handler: 'user.myRegistrations',
 *     config: { prefix: '' },
 *   });
 *
 *   // `auth` is a factory: wrap it, and change the action on the object it returns
 *   const createAuth = plugin.controllers.auth;
 *   plugin.controllers.auth = ({ strapi }) => {
 *     const auth = createAuth({ strapi });
 *     return {
 *       ...auth,
 *       async register(ctx, next) {
 *         return auth.register(ctx, next);
 *       },
 *     };
 *   };
 *
 *   return plugin;
 * };
 * ```
 */
export type Extension<
  TControllers extends Record<string, Factory<Controller>> = Record<string, Factory<Controller>>,
  TRoutes extends Record<string, RouterConfig> | RouteInput[] = Record<
    string,
    RouterInput | ContentApiRouterFactory
  >,
> = Omit<LoadedPlugin, 'config' | 'controllers' | 'routes'> & {
  config: Record<string, unknown>;
  controllers: TControllers;
  routes: TRoutes;
};

export * as Config from './config';
