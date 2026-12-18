import type * as http from 'http';
import type { Duplex } from 'stream';
import type Router from '@koa/router';
import type Koa from 'koa';
import type * as Core from '../core';
import type * as Http from './http';

export interface HTTPServer extends http.Server {
  destroy: () => Promise<void>;
}

export interface FetchHandlerOptions {
  /**
   * Optional mount prefix stripped from incoming request URLs before routing
   * (for example `'/cms'` when embedding Strapi at `/cms/*` in a host server).
   */
  basePath?: string;
}

export type FetchHandler = (request: Request) => Promise<Response>;

export interface UpgradeContext {
  /** Extracted path parameters matched from Strapi's route grammar (e.g. `:model`, `:documentId`). */
  params: Record<string, string>;
  /** Matched normalized pathname after any host `basePath` prefix has been stripped. */
  path: string;
}

/**
 * Framework-agnostic handler for Node HTTP `Upgrade` requests (such as WebSockets for
 * Data Transfer or live collaboration). Attached directly to a Node `http.Server`'s
 * `'upgrade'` event without going through Koa or Hono.
 */
export type UpgradeHandler = (
  req: http.IncomingMessage,
  socket: Duplex,
  head: Buffer,
  ctx: UpgradeContext
) => void | Promise<void>;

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
  /** Handles a standard Web Fetch `Request` and returns a Web Fetch `Response`. */
  fetch(request: Request): Promise<Response>;
  /**
   * Returns a standalone Web Fetch handler `(request: Request) => Promise<Response>` for
   * embedding Strapi into any Fetch-native host runtime or framework (Hono, Bun, Deno,
   * Cloudflare Workers, Next.js Route Handlers), with optional `basePath` prefix stripping.
   */
  createFetchHandler(options?: FetchHandlerOptions): FetchHandler;
  /**
   * Returns a standard Node `http.RequestListener` for embedding Strapi into any Node HTTP
   * server or framework (`node:http`, Express, Koa, Fastify), with optional `basePath` stripping.
   */
  toNodeHandler(options?: FetchHandlerOptions): http.RequestListener;
  /**
   * Registers a framework-agnostic Node HTTP `Upgrade` handler (e.g. Data Transfer or
   * live-collaboration WebSockets) using Strapi's route path grammar (`static`, `:param`,
   * `:param?`, trailing `*`). Automatically attached to `strapi.server.httpServer`.
   */
  upgrade(path: string, handler: UpgradeHandler): this;
  /**
   * Attaches Strapi's registered HTTP `Upgrade` handlers to an external Node `http.Server`
   * (for example when embedding Strapi via `toNodeHandler({ basePath })`).
   * Returns a cleanup function that removes the listener.
   */
  attachUpgradeHandlers(nodeServer: http.Server, options?: FetchHandlerOptions): () => void;
  /** Lists all framework-agnostic routes registered in Strapi's `RouteRegistry`. */
  listHttpRoutes(): Http.RouteDescriptor[];
  /** @deprecated Lists legacy Koa router layers — prefer `listHttpRoutes()`. */
  listRoutes(): Router.Layer[];
  listen: HTTPServer['listen'];
  destroy(): Promise<void>;
}
