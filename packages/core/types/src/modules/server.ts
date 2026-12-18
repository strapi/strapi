import type * as http from 'http';
import type * as Core from '../core';
import type * as Http from './http';

export interface HTTPServer extends http.Server {
  destroy: () => Promise<void>;
}

export interface API {
  listRoutes(): Http.RouteDescriptor[];
  use(fn: Http.HttpMiddleware): API;
  routes(routes: Core.Router | Omit<Core.Route, 'info'>[]): this;
  mount(router: any): this;
}

export interface Server {
  /** @deprecated Legacy escape hatch — prefer Strapi's framework-agnostic HTTP APIs. */
  app?: any;
  /** @deprecated Legacy escape hatch — prefer `routes()`, `replaceRoute()`, `use()`, `listRoutes()`, and `matchRoute()`. */
  router?: any;
  httpServer: HTTPServer;
  api(name: 'content-api'): API;
  api(name: 'admin'): API;
  api(name: string): API;
  use(...fns: Http.HttpMiddleware[]): this;
  use(pattern: string, ...fns: Http.HttpMiddleware[]): this;
  routes(routes: Core.Router | Core.Route[] | Omit<Core.Route, 'info'>[]): this;
  replaceRoute(method: Http.HttpMethod, path: string, route: Core.Route): this;
  matchRoute(method: string, path: string): Http.MatchedRoute | undefined;
  mount(): this;
  initRouting(): this;
  initMiddlewares(): Promise<this>;
  listRoutes(): Http.RouteDescriptor[];
  listen: HTTPServer['listen'];
  destroy(): Promise<void>;
}
