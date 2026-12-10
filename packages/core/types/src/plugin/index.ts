import { env } from '@strapi/utils';
import type { ContentApiRoutesFactory as UtilsContentApiRoutesFactory } from '@strapi/utils';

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
 *
 * Same type as `ContentApiRoutesFactory<RouteInput[]>` from `@strapi/utils`.
 */
export type ContentApiRoutesFactory = UtilsContentApiRoutesFactory<RouteInput[]>;

/**
 * The plugin that Strapi passes to an application extension, `src/extensions/<plugin>/strapi-server`,
 * and that the extension returns. Strapi replaces the plugin with the return value, so the
 * extension must return it. The extension can be sync or async.
 *
 * It differs from `LoadedPlugin` in two members, and takes the controllers and routes types as
 * type parameters:
 * - `config` is the merged plugin config: Strapi applies and validates the user config before it
 *   runs the extension, and does not validate it again. Set keys on `plugin.config` itself.
 * - each router holds input routes (`info` optional). By default a router is a router object or a
 *   `ContentApiRoutesFactory`, so `plugin.routes['content-api'].routes.push(route)` compiles.
 * - `controllers` is a type parameter. By default each controller is an object of actions or a
 *   factory that returns one, as in `LoadedPlugin`: a plugin can mix both (e.g. in
 *   users-permissions, `user` is an object and `auth` is a factory). Pass the controllers type of
 *   the plugin to read or change an action without narrowing.
 *
 * `contentTypes` holds the content types as the plugin declares them: Strapi sets `schema.uid`,
 * `schema.modelType` and `schema.modelName` after the extension.
 *
 * Pass the routes type of the plugin too. The default routes type does not describe three shapes,
 * for which `.routes.push` compiles and Strapi then fails at startup: a plugin without routes holds
 * `[]`; a plain router factory (as the plugin generator writes it) has no `.routes`; the `routes`
 * getter of a `createCoreRouter` router throws, because Strapi registers plugin content types after
 * the extension.
 *
 * Do not narrow a router with `typeof router !== 'function'` before you push a route: the content
 * API router of a core plugin is a function (`ContentApiRoutesFactory`), so that branch never runs
 * and the route is not added. With the routes type of the plugin, as in the example, that narrowing
 * fails to compile.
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
 * type UsersPermissionsRoutes = {
 *   admin: Core.RouterInput;
 *   'content-api': Plugin.ContentApiRoutesFactory;
 * };
 *
 * export default (
 *   plugin: Plugin.Extension<UsersPermissionsControllers, UsersPermissionsRoutes>
 * ) => {
 *   // `user` is an object: add or replace an action on it
 *   plugin.controllers.user.myRegistrations = async (ctx) => {
 *     ctx.body = [];
 *   };
 *
 *   // `prefix: ''` serves the route at /api/users/me/registrations, not under /api/users-permissions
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
 *   // Strapi replaces the plugin with the return value
 *   return plugin;
 * };
 * ```
 */
export type Extension<
  TControllers extends Record<string, Factory<Controller>> = Record<string, Factory<Controller>>,
  TRoutes extends Record<string, RouterConfig> | RouteInput[] = Record<
    string,
    RouterInput | ContentApiRoutesFactory
  >,
> = Omit<LoadedPlugin, 'config' | 'controllers' | 'routes'> & {
  config: Record<string, unknown>;
  controllers: TControllers;
  routes: TRoutes;
};

export * as Config from './config';
