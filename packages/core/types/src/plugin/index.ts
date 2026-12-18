import { env } from '@strapi/utils';
import type { ContentApiRoutesFactory as UtilsContentApiRoutesFactory } from '@strapi/utils';

import type {
  CoreAPI,
  Strapi,
  Router,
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
 * A router as a plugin holds it when its extension runs, before Strapi registers the routes: a
 * router object, a `ContentApiRoutesFactory`, a plain router factory, an array of routes, or a
 * router made with `createCoreRouter`.
 *
 * Only the router object and the `ContentApiRoutesFactory` expose their routes as `.routes`. A plain
 * factory has no `.routes`, and the `routes` getter of a `createCoreRouter` router throws until
 * Strapi registers the plugin content types, after the extension.
 */
type ExtensionRouter =
  | RouterInput
  | ContentApiRoutesFactory
  | ((params: { strapi: Strapi }) => RouterInput)
  | RouteInput[]
  | CoreAPI.Router.Router;

/**
 * The routes of a plugin when its extension runs: routers by name, or one array of routes. A plugin
 * without routes holds an empty array.
 */
type ExtensionRoutes = Record<string, ExtensionRouter> | RouteInput[];

/**
 * The type options of `Extension` and `ExtensionPlugin`. Each one is optional and has a default.
 */
type ExtensionOptions = {
  /**
   * The controllers of the plugin. Default: each controller is an object of actions or a factory
   * that returns one.
   */
  controllers?: Record<string, Factory<Controller>>;
  /**
   * The routes of the plugin. Default: any shape a plugin can hold (`ExtensionRoutes`), so a route
   * can be pushed only after a check, or with this option.
   */
  routes?: ExtensionRoutes;
};

/**
 * The value of an `ExtensionOptions` member without `undefined`, or its default when nothing else
 * is left. A generic wrapper can pass `{ controllers: undefined }` or `{ routes: undefined }`
 * explicitly: the member then keeps its default instead of becoming `undefined`. An optional key
 * (`Plugin.Extension<Partial<Options>>`) gives the declared type.
 */
type ExtensionOption<TValue, TDefault> = [Exclude<TValue, undefined>] extends [never]
  ? TDefault
  : Exclude<TValue, undefined>;

/**
 * A content type schema as the plugin declares it: Strapi sets `uid`, `modelType` and `modelName`,
 * and defaults `kind` to `collectionType`, when it registers the content type, after the
 * extension.
 */
type ExtensionContentTypeSchema = Omit<
  ContentTypeSchema,
  'uid' | 'modelType' | 'modelName' | 'kind'
> &
  Partial<Pick<ContentTypeSchema, 'uid' | 'modelType' | 'modelName' | 'kind'>>;

/**
 * The plugin that Strapi passes to an application extension, `src/extensions/<plugin>/strapi-server`,
 * and that the extension returns. Type the extension itself with `Extension`.
 *
 * It differs from `LoadedPlugin` in four members, and takes the controllers and routes types of the
 * plugin as options (`Plugin.ExtensionPlugin<{ controllers?: …; routes?: … }>`):
 * - `config` is the merged plugin config: Strapi applies and validates the user config before it
 *   runs the extension, and does not validate it again. Set keys on `plugin.config` itself.
 * - `routes` holds the routers as the plugin declares them, with input routes (`info` optional).
 *   By default it is any shape a plugin can hold: routers by name (router objects,
 *   `ContentApiRoutesFactory`, plain router factories, arrays of routes, `createCoreRouter`
 *   routers), or one array of routes (a plugin without routes holds `[]`). Only some of them expose
 *   `.routes`, so `plugin.routes['content-api'].routes.push(route)` compiles only with the routes
 *   type of the plugin in the `routes` option.
 * - `controllers` keeps the `LoadedPlugin` type by default: each controller is an object of actions
 *   or a factory that returns one, and a plugin can mix both (e.g. in users-permissions, `user` is
 *   an object and `auth` is a factory). Pass the controllers type of the plugin in the
 *   `controllers` option to read or change an action without narrowing.
 * - `contentTypes` holds the content types as the plugin declares them: `schema.uid`,
 *   `schema.modelType`, `schema.modelName` and `schema.kind` are optional, because Strapi sets them
 *   when it registers the content types, after the extension.
 */
export type ExtensionPlugin<TOptions extends ExtensionOptions = ExtensionOptions> = Omit<
  LoadedPlugin,
  'config' | 'controllers' | 'routes' | 'contentTypes'
> & {
  config: Record<string, unknown>;
  controllers: 'controllers' extends keyof TOptions
    ? ExtensionOption<TOptions['controllers'], Record<string, Factory<Controller>>>
    : Record<string, Factory<Controller>>;
  routes: 'routes' extends keyof TOptions
    ? ExtensionOption<TOptions['routes'], ExtensionRoutes>
    : ExtensionRoutes;
  contentTypes: Record<string, { schema: ExtensionContentTypeSchema }>;
};

/**
 * An application extension of a plugin, the default export of
 * `src/extensions/<plugin>/strapi-server`. Strapi calls it with the plugin (`ExtensionPlugin`) and
 * replaces the plugin with the return value, so the extension must return the plugin. It can be
 * sync or async: the loader awaits it.
 *
 * Do not narrow a router with `typeof router !== 'function'` before you push a route: the content
 * API router of a core plugin is a function (`ContentApiRoutesFactory`), so that branch never runs
 * and the route is not added. With the routes type of the plugin, as in the example, that narrowing
 * fails to compile.
 *
 * The return type keeps the options, so a chained extension stays typed. To replace a member with
 * another valid shape, declare that shape in the options, e.g.
 * `routes: { 'content-api': Core.RouterInput | Plugin.ContentApiRoutesFactory }`: the swap then
 * compiles without a cast. An `as` cast remains the fallback.
 *
 * @example
 * ```ts
 * import type { Core, Plugin } from '@strapi/strapi';
 *
 * const extension: Plugin.Extension<{
 *   controllers: {
 *     user: Core.Controller;
 *     auth: (params: { strapi: Core.Strapi }) => Core.Controller;
 *   };
 *   routes: {
 *     admin: Core.RouterInput;
 *     'content-api': Plugin.ContentApiRoutesFactory;
 *   };
 * }> = (plugin) => {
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
 *
 * export default extension;
 * ```
 */
export type Extension<TOptions extends ExtensionOptions = ExtensionOptions> = (
  plugin: ExtensionPlugin<TOptions>
) => ExtensionPlugin<TOptions> | Promise<ExtensionPlugin<TOptions>>;

export * as Config from './config';
