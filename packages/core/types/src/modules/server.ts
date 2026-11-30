import type * as http from 'http';
import type KoaRouter from '@koa/router';
import type Koa from 'koa';
import type * as Core from '../core';

export interface HTTPServer extends http.Server {
  destroy: () => Promise<void>;
}

export interface API {
  listRoutes(): KoaRouter.Layer[];
  use(fn: KoaRouter.Middleware): API;
  routes(routes: Core.Router | Omit<Core.Route, 'info'>[]): this;
  mount(router: KoaRouter): this;
}

export interface Server {
  app: Koa;
  router: KoaRouter;
  httpServer: HTTPServer;
  api(name: 'content-api'): API;
  api(name: 'admin'): API;
  use(...args: Parameters<Koa['use']>): Server;
  routes(routes: Core.Router | Omit<Core.Route, 'info'>[]): this;
  mount(): this;
  initRouting(): this;
  initMiddlewares(): Promise<this>;
  listRoutes(): KoaRouter.Layer[];
  listen: HTTPServer['listen'];
  destroy(): Promise<void>;
}

/*
 * Router types
 *
 * The `@koa/router` 12 types that `strapi.server` exposes with strict types (`StrictServer`),
 * written in Strapi so that they do not come from `@types/koa__router` (a devDependency, so apps
 * would see `any`). They follow `@types/koa__router` 12.0.0, except `RouterParamName`, which follows
 * the `path-to-regexp` 6 keys that `@koa/router` 12 produces. Strapi 5 stays on Koa 2 and
 * `@koa/router` 12, so they do not need to follow a newer router.
 *
 * Without strict types, `strapi.server` is `Server`, which keeps the `@types/koa__router` types
 * (`any` in apps that do not install it), so its type errors do not change.
 */

/** Options of a router (`new Router(options)`). */
export interface RouterOptions {
  prefix?: string | undefined;
  methods?: string[] | undefined;
  routerPath?: string | undefined;
  sensitive?: boolean | undefined;
  strict?: boolean | undefined;
  exclusive?: boolean | undefined;
  host?: string | RegExp | undefined;
}

/** What the router adds to the Koa context of a matched route. */
export interface RouterParamContext<StateT = Koa.DefaultState, ContextT = Koa.DefaultContext> {
  /** The route parameters, such as `id` for `/articles/:id`. */
  params: Record<string, string>;
  router: Router<StateT, ContextT>;
  _matchedRoute: string | RegExp | undefined;
  _matchedRouteName: string | undefined;
}

/** The context a router middleware receives: the Koa context and `RouterParamContext`. */
export type RouterContext<
  StateT = Koa.DefaultState,
  ContextT = Koa.DefaultContext,
  BodyT = unknown,
> = Koa.ParameterizedContext<StateT, ContextT & RouterParamContext<StateT, ContextT>, BodyT>;

/** A middleware registered on a router or on a route. */
export type RouterMiddleware<
  StateT = Koa.DefaultState,
  ContextT = Koa.DefaultContext,
  BodyT = unknown,
> = Koa.Middleware<StateT, ContextT & RouterParamContext<StateT, ContextT>, BodyT>;

/** A middleware registered with `router.param(name, middleware)`, called with the parameter value. */
export interface RouterParamMiddleware<
  StateT = Koa.DefaultState,
  ContextT = Koa.DefaultContext,
  BodyT = unknown,
> {
  (param: string, ctx: RouterContext<StateT, ContextT, BodyT>, next: Koa.Next): unknown;
}

/** Options of `router.allowedMethods()`. */
export interface RouterAllowedMethodsOptions {
  throw?: boolean | undefined;
  notImplemented?: (() => unknown) | undefined;
  methodNotAllowed?: (() => unknown) | undefined;
}

/** Options of a router layer (a route). */
export interface RouterLayerOptions {
  name: string | null;
  sensitive?: boolean | undefined;
  strict?: boolean | undefined;
  end?: boolean | undefined;
  prefix?: string | undefined;
  ignoreCaptures?: boolean | undefined;
}

/**
 * A parameter of a layer path: a `Key` of `path-to-regexp` 6, which `@koa/router` 12 uses. Unlike
 * the rest of these types, it does not follow `@types/koa__router` 12.0.0, which declares the keys
 * of older `path-to-regexp` versions (`optional`, `repeat`, ...).
 */
export interface RouterParamName {
  /** The parameter name, or its index for an unnamed group, such as `(.*)`. */
  name: string | number;
  prefix: string;
  suffix: string;
  pattern: string;
  /** `''`, `'?'`, `'*'` or `'+'`. */
  modifier: string;
}

/** A route registered on a router: an entry of `router.stack` and of `listRoutes()`. */
export interface RouterLayer {
  opts: RouterLayerOptions;
  name: string | null;
  /** The HTTP methods of the route, upper case. Empty for a middleware added with `use`. */
  methods: string[];
  paramNames: RouterParamName[];
  stack: RouterMiddleware[];
  regexp: RegExp;
  path: string;
  match(path: string): boolean;
  params<ParamT extends string = string>(
    path: string | RegExp,
    captures: ParamT[],
    params?: Record<string, unknown>
  ): { [key in ParamT]?: string };
  captures(path: string): string[];
  url(params: object): string;
  param(param: string, middleware: RouterParamMiddleware): RouterLayer;
  setPrefix(prefix: string): RouterLayer;
}

/** The layers `router.match(path, method)` finds for a request. */
export interface RouterRoutesMatch {
  path: RouterLayer[];
  pathAndMethod: RouterLayer[];
  route: boolean;
}

/**
 * The signature of a router HTTP method (`get`, `post`, ...): a route with or without a name.
 * The type arguments extend the state (`T`), the context (`U`) and the body (`B`) of the route.
 * `@types/koa__router` defaults `T` and `U` to `{}`; `unknown` is the same in an intersection.
 */
export interface RouterVerb<StateT = Koa.DefaultState, ContextT = Koa.DefaultContext> {
  <T = unknown, U = unknown, B = unknown>(
    name: string,
    path: string | RegExp,
    ...middleware: Array<RouterMiddleware<StateT & T, ContextT & U, B>>
  ): Router<StateT, ContextT>;
  <T = unknown, U = unknown, B = unknown>(
    path: string | RegExp | Array<string | RegExp>,
    ...middleware: Array<RouterMiddleware<StateT & T, ContextT & U, B>>
  ): Router<StateT, ContextT>;
}

/**
 * A `@koa/router` 12 router instance, such as `strapi.server.router`: the router that
 * `strapi.server` serves requests with. It is not `Core.Router`, which is a route configuration
 * (`type`, `prefix` and `routes`) that Strapi registers on such a router.
 */
export interface Router<StateT = Koa.DefaultState, ContextT = Koa.DefaultContext> {
  opts: RouterOptions;
  methods: string[];
  params: object;
  stack: RouterLayer[];
  use(...middleware: Array<RouterMiddleware<StateT, ContextT>>): Router<StateT, ContextT>;
  use(
    path: string | string[] | RegExp,
    ...middleware: Array<RouterMiddleware<StateT, ContextT>>
  ): Router<StateT, ContextT>;
  get: RouterVerb<StateT, ContextT>;
  post: RouterVerb<StateT, ContextT>;
  put: RouterVerb<StateT, ContextT>;
  link: RouterVerb<StateT, ContextT>;
  unlink: RouterVerb<StateT, ContextT>;
  delete: RouterVerb<StateT, ContextT>;
  del: RouterVerb<StateT, ContextT>;
  head: RouterVerb<StateT, ContextT>;
  options: RouterVerb<StateT, ContextT>;
  patch: RouterVerb<StateT, ContextT>;
  all: RouterVerb<StateT, ContextT>;
  prefix(prefix: string): Router<StateT, ContextT>;
  routes(): RouterMiddleware<StateT, ContextT>;
  middleware(): RouterMiddleware<StateT, ContextT>;
  allowedMethods(options?: RouterAllowedMethodsOptions): RouterMiddleware<StateT, ContextT>;
  redirect(source: string, destination: string, code?: number): Router<StateT, ContextT>;
  register(
    path: string | RegExp,
    methods: string[],
    middleware: RouterMiddleware<StateT, ContextT> | Array<RouterMiddleware<StateT, ContextT>>,
    opts?: RouterLayerOptions
  ): RouterLayer;
  route(name: string): RouterLayer | boolean;
  url(name: string, params?: unknown, options?: { query: object | string }): Error | string;
  match(path: string, method: string): RouterRoutesMatch;
  param<BodyT = unknown>(
    param: string,
    middleware: RouterParamMiddleware<StateT, ContextT, BodyT>
  ): Router<StateT, ContextT>;
}

/**
 * An API of the server (`strapi.server.api(name)`) with strict types: its routes and middleware use
 * the router types above.
 */
export interface StrictAPI {
  listRoutes(): RouterLayer[];
  use(fn: RouterMiddleware): StrictAPI;
  routes(routes: Core.Router | Omit<Core.Route, 'info'>[]): this;
  mount(router: Router): this;
}

/**
 * `strapi.server` with strict types: `router`, `listRoutes()` and the APIs use the router types
 * above. Without strict types, `strapi.server` is `Server`.
 */
export interface StrictServer {
  app: Koa;
  router: Router;
  httpServer: HTTPServer;
  api(name: 'content-api'): StrictAPI;
  api(name: 'admin'): StrictAPI;
  use(...args: Parameters<Koa['use']>): this;
  routes(routes: Core.Router | Omit<Core.Route, 'info'>[]): this;
  mount(): this;
  initRouting(): this;
  initMiddlewares(): Promise<this>;
  listRoutes(): RouterLayer[];
  listen: HTTPServer['listen'];
  destroy(): Promise<void>;
}
