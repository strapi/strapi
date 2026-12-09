import type { Strapi } from './strapi';
import type { Route, RouteInput, RouteInputFor } from './route';

export type RouterType = 'admin' | 'content-api';

export interface Router {
  type: RouterType;
  prefix?: string;
  routes: Route[];
}

export interface RouterInput extends Omit<Router, 'routes'> {
  routes: RouteInput[];
}

/**
 * The `type` of a {@link RouterInputFor} router, from its namespace. Strapi sets it when it registers
 * the router (`packages/core/core/src/services/server/register-routes.ts`):
 *
 * - An API router (`api::<name>`) is always `content-api`: `registerAPIRoutes` overwrites the
 *   declared value, so the router takes no `type`.
 * - A plugin router (`plugin::<name>`) is `admin` unless it declares `content-api`.
 * - Without a namespace, `type` is optional.
 */
type RouterTypeFor<TNamespace extends string> = [TNamespace] extends [never]
  ? RouterType
  : [TNamespace] extends [`api::${string}`]
    ? never
    : RouterType;

/**
 * A router whose string handlers must reference an action of `TControllers`. See
 * {@link ControllerActionReference}. Its `type` depends on `TNamespace` ({@link RouterTypeFor}): an
 * API router takes none, a plugin router defaults to `admin`.
 */
export interface RouterInputFor<TControllers, TNamespace extends string = never> extends Omit<
  Router,
  'routes' | 'type'
> {
  type?: RouterTypeFor<TNamespace>;
  routes: RouteInputFor<TControllers, TNamespace>[];
}

export type RouterConfig = RouterInput | ((params: { strapi: Strapi }) => RouterInput);

/**
 * A router object of a loaded API or plugin module, with strict types: the router as the module
 * declared it, or the router Strapi built when it registered the routes (`server.initRouting()`, in
 * the bootstrap phase). `type` and `prefix` may be missing until then: Strapi defaults them.
 *
 * `routes` may be missing in every phase: an API router file may export an object without routes,
 * e.g. `export default {}`. Read them with `routesOf` (`@strapi/utils`). As `RouterObjectLike`
 * (`@strapi/utils`), `call?: never` keeps factories out, so that `isBuiltRouter` narrows router
 * objects apart from factories.
 */
export type ModuleRouterObject = {
  type?: RouterType;
  prefix?: string;
  routes?: RouteInput[];
  call?: never;
};

/**
 * A router factory of a loaded API or plugin module, with strict types, as the module declared it.
 * Strapi calls it with `{ strapi }` when it registers the routes, and keeps the router it returns
 * instead. Factories made with `createContentApiRoutesFactory` (`@strapi/utils`) also expose their
 * routes as `.routes`; other factories do not.
 */
export type ModuleRouterFactory = ((params: { strapi: Strapi }) => ModuleRouterObject) & {
  routes?: RouteInput[];
};

/**
 * A router of a loaded API or plugin module, with strict types, in any lifecycle phase. Read its
 * routes with `routesOf`, and narrow it with `isBuiltRouter` (`@strapi/utils`).
 */
export type ModuleRouter = ModuleRouterObject | ModuleRouterFactory;

/**
 * The routers of a loaded API (`strapi.api(name).routes`), keyed by router file, with strict types.
 * An API router file may also export an array of routes: that entry stays an array in every phase.
 */
export type ModuleRoutes = Record<string, ModuleRouter | RouteInput[]>;

/**
 * The routes of a loaded plugin (`strapi.plugin(name).routes`), with strict types: its routers keyed
 * by name, or the one array of routes the plugin declared, which stays an array in every phase.
 * A router of the map may also be an array of routes, e.g. a router file that exports an array: that
 * entry is the array until Strapi registers the routes, then the admin router built from it.
 */
export type PluginRoutes = Record<string, ModuleRouter | RouteInput[]> | RouteInput[];
