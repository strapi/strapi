import type * as Core from '../core';
import type * as Http from './http';
import type { NodeServerAdapter } from './node-server';

export type { FetchClientInfo, FetchHandler, FetchHandlerOptions, HttpKernel } from './http';

export type {
  HTTPServer,
  NodeHandlerOptions,
  AttachUpgradeOptions,
  UpgradeContext,
  UpgradeHandler,
  NodeServerAdapter,
} from './node-server';

export interface API {
  listRoutes(): Http.RouteDescriptor[];
  use(fn: Http.HttpMiddleware): API;
  routes(routes: Core.Router | Omit<Core.Route, 'info'>[]): this;
  mount(router: any): this;
}

export interface Server extends Http.HttpKernel, NodeServerAdapter {
  /** @deprecated Legacy escape hatch — prefer Strapi's framework-agnostic HTTP APIs. */
  app?: any;
  /** @deprecated Legacy escape hatch — prefer `routes()`, `replaceRoute()`, `use()`, `listRoutes()`, and `matchRoute()`. */
  router?: any;
  api(name: 'content-api'): API;
  api(name: 'admin'): API;
  api(name: string): API;
  routes(routes: Core.Router | Core.Route[] | Omit<Core.Route, 'info'>[]): this;
  mount(): this;
  initRouting(): this;
  initMiddlewares(): Promise<this>;
}
