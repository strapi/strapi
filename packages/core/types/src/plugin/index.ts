import { env } from '@strapi/utils';

import type {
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
 * It is a factory function that Strapi calls with `{ strapi }` when it registers the routes. It also
 * exposes the routes it returns as `.routes`, so an extension can add a route with
 * `plugin.routes['content-api'].routes.push(route)`. Strapi fills the `info` of each route.
 */
export type ContentApiRouterFactory = ((params: { strapi: Strapi }) => RouterInput) & {
  routes: RouteInput[];
};

/**
 * The plugin that Strapi passes to an application extension, `src/extensions/<plugin>/strapi-server`,
 * and that the extension returns.
 *
 * Unlike `LoadedPlugin`, `controllers` are objects of actions and each router holds input routes
 * (`info` optional), so an extension can read `plugin.controllers.user.me` and push a route on
 * `plugin.routes['content-api'].routes` without narrowing.
 *
 * Do not narrow a router with `typeof router !== 'function'` before you push a route: the content
 * API router of a core plugin is a function (`ContentApiRouterFactory`), so that branch never runs
 * and the route is not added.
 *
 * @example
 * ```ts
 * import type { Plugin } from '@strapi/strapi';
 *
 * export default (plugin: Plugin.Extension) => {
 *   plugin.routes['content-api'].routes.push({
 *     method: 'GET',
 *     path: '/users/me/registrations',
 *     handler: 'user.myRegistrations',
 *   });
 *
 *   return plugin;
 * };
 * ```
 *
 * The default `controllers` type matches plugins whose controllers are all objects (e.g.
 * users-permissions, email). For a plugin with factory controllers (e.g. upload,
 * content-type-builder, i18n's `ai-localization-jobs`), pass the controllers type, e.g.
 * `Plugin.Extension<Record<string, (params: { strapi: Core.Strapi }) => Core.Controller>>`.
 */
export type Extension<
  TControllers extends Record<string, Factory<Controller>> = Record<string, Controller>,
  TRoutes extends Record<string, RouterInput | ContentApiRouterFactory> = Record<
    string,
    RouterInput | ContentApiRouterFactory
  >,
> = Omit<LoadedPlugin, 'controllers' | 'routes'> & {
  controllers: TControllers;
  routes: TRoutes;
};

export * as Config from './config';
