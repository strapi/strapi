import type * as http from 'http';
import type Router from '@koa/router';
import type Koa from 'koa';
import type * as Core from '../core';
import type * as Http from './http';

export interface HTTPServer extends http.Server {
  destroy: () => Promise<void>;
}

export interface API {
  listRoutes(): Router.Layer[];
  use(fn: Router.Middleware): API;
  routes(routes: Core.Router | Omit<Core.Route, 'info'>[]): this;
  mount(router: Router): this;
}

export interface Server {
  /** @deprecated Transitional legacy Koa app — prefer Strapi's framework-agnostic HTTP APIs. */
  app: Koa;
  /** @deprecated Transitional legacy Koa router — prefer `route()`, `replaceRoute()`, `useHttp()`, and `listHttpRoutes()`. */
  router: Router;
  httpServer: HTTPServer;
  api(name: 'content-api'): API;
  api(name: 'admin'): API;
  use(...args: Parameters<Koa['use']>): Server;
  /** Registers a framework-agnostic Strapi HTTP route backed by Strapi's `RouteRegistry` and `HttpContext`. */
  route(route: Http.HttpRouteDefinition): this;
  /** Replaces an existing framework-agnostic Strapi HTTP route by method & path. */
  replaceRoute(method: Http.HttpMethod, path: string, route: Http.HttpRouteDefinition): this;
  /** Registers a framework-agnostic Strapi HTTP middleware globally or scoped to a path prefix. */
  useHttp(middleware: Http.HttpMiddleware): this;
  useHttp(path: string, middleware: Http.HttpMiddleware): this;
  routes(routes: Core.Router | Omit<Core.Route, 'info'>[]): this;
  mount(): this;
  initRouting(): this;
  initMiddlewares(): Promise<this>;
  /** Lists all framework-agnostic routes registered in Strapi's `RouteRegistry`. */
  listHttpRoutes(): Http.RouteDescriptor[];
  /** @deprecated Lists legacy Koa router layers — prefer `listHttpRoutes()`. */
  listRoutes(): Router.Layer[];
  listen: HTTPServer['listen'];
  destroy(): Promise<void>;
}
