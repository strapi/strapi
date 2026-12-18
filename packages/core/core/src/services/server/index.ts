import type http from 'node:http';
import type { Duplex } from 'node:stream';
import Router from '@koa/router';
import { Hono } from 'hono';
import { getRequestListener } from '@hono/node-server';
import type { Core, Modules } from '@strapi/types';

import { createHTTPServer } from './http-server';
import { createRouteManager } from './routing';
import { createAdminAPI } from './admin-api';
import { createContentAPI } from './content-api';
import registerAllRoutes from './register-routes';
import { markRoutesRegistered } from './routes-registration';
import registerApplicationMiddlewares from './register-middlewares';
import createKoaApp from './koa';
import {
  createKoaFetchHandler,
  extractSocketInfo,
  normalizeBasePath,
  rewriteRequestBasePath,
  type NodeBindingsEnv,
} from './fetch-bridge';
import {
  createRouteRegistry,
  matchStrapiRoutePath,
  normalizeRoutePath,
  validateStrapiRoutePath,
} from './route-registry';
import { createHonoRouteMatcher } from './route-matchers';
import requestCtx from '../request-context';

const createServer = (strapi: Core.Strapi): Modules.Server.Server => {
  // Transitional legacy Koa app & router (kept while core middlewares/controllers migrate to HttpContext)
  const app = createKoaApp({
    proxy: strapi.config.get('server.proxy.koa'),
    proxyIpHeader: strapi.config.get('server.proxy.ipHeader'),
    maxIpsCount: strapi.config.get('server.proxy.maxIpsCount'),
    keys: strapi.config.get('server.app.keys'),
  });

  app.use((ctx, next) => requestCtx.run(ctx, () => next()));

  const router = new Router();

  const routeManager = createRouteManager(strapi);

  const koaFetchHandler = createKoaFetchHandler(app);

  const apis = {
    'content-api': createContentAPI(strapi),
    admin: createAdminAPI(strapi),
  };

  const state = {
    mounted: false,
  };

  // Strapi-owned framework-agnostic route registry + swappable matcher (Hono by default)
  const routeRegistry = createRouteRegistry();
  const routeMatcher = createHonoRouteMatcher(routeRegistry);

  // Native framework-agnostic `/_health` route — zero Koa or Hono types in the handler
  routeRegistry.add({
    method: 'ALL',
    path: '/_health',
    handler(ctx) {
      ctx.response.set('strapi', 'You are so French!');
      return ctx.response.empty(204);
    },
  });

  // Built-in Fetch-native Hono app: Strapi's primary HTTP entry point
  const hono = new Hono<{ Bindings: NodeBindingsEnv }>();

  hono.onError((error) => {
    strapi.log.error(error);
    return new Response('Internal Server Error', { status: 500 });
  });

  // Dispatch first to Strapi's framework-agnostic route registry, falling back to legacy Koa
  hono.all('*', async (c) => {
    const matched = await routeMatcher.match(c.req.raw, c.env);
    if (matched) {
      return matched;
    }

    if (!state.mounted) {
      server.mount();
    }
    return koaFetchHandler(c.req.raw, extractSocketInfo(c.env));
  });

  const handleFetchWithEnv = (request: Request, env?: NodeBindingsEnv): Promise<Response> => {
    if (!state.mounted) {
      server.mount();
    }
    return Promise.resolve(hono.fetch(request, env));
  };

  const handleFetch: Modules.Server.FetchHandler = (request) => handleFetchWithEnv(request);

  // Framework-agnostic Node HTTP Upgrade handlers (Data Transfer, live collaboration, etc.)
  const upgradeHandlers = new Map<string, Modules.Server.UpgradeHandler>();

  const attachUpgradeHandlers = (
    nodeServer: http.Server,
    options: Modules.Server.FetchHandlerOptions = {}
  ): (() => void) => {
    const basePath = normalizeBasePath(options.basePath);

    const onUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      let pathname: string;
      try {
        pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      } catch {
        if (nodeServer.listenerCount('upgrade') === 1 && !socket.destroyed && socket.writable) {
          socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          socket.destroy();
        }
        return;
      }

      if (basePath) {
        if (pathname === basePath) {
          pathname = '/';
        } else if (pathname.startsWith(`${basePath}/`)) {
          pathname = pathname.slice(basePath.length);
        } else {
          return;
        }
      }

      const normalizedPath = normalizeRoutePath(pathname);
      let matchedHandler: Modules.Server.UpgradeHandler | undefined;
      let matchedParams: Record<string, string> | undefined;

      for (const [pattern, candidate] of upgradeHandlers.entries()) {
        const params = matchStrapiRoutePath(pattern, normalizedPath);
        if (params !== null) {
          matchedHandler = candidate;
          matchedParams = params;
          break;
        }
      }

      if (!matchedHandler) {
        // Only reject unmatched upgrades if Strapi is the sole `'upgrade'` listener on this server
        if (nodeServer.listenerCount('upgrade') === 1 && !socket.destroyed && socket.writable) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          socket.destroy();
        }
        return;
      }

      Promise.resolve(
        matchedHandler(req, socket, head, {
          params: matchedParams ?? {},
          path: normalizedPath,
        })
      ).catch((error) => {
        strapi.log.error(error);
        if (!socket.destroyed && socket.writable) {
          socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
          socket.destroy();
        }
      });
    };

    nodeServer.on('upgrade', onUpgrade);

    return () => {
      nodeServer.off('upgrade', onUpgrade);
    };
  };

  const createFetchHandler = (
    options: Modules.Server.FetchHandlerOptions = {}
  ): Modules.Server.FetchHandler => {
    const basePath = normalizeBasePath(options.basePath);
    if (!basePath) {
      return (request) => handleFetchWithEnv(request);
    }
    return (request) => handleFetchWithEnv(rewriteRequestBasePath(request, basePath));
  };

  const toNodeHandler = (
    options: Modules.Server.FetchHandlerOptions = {}
  ): http.RequestListener => {
    const basePath = normalizeBasePath(options.basePath);
    const fetchWithBindings = (request: Request, env?: NodeBindingsEnv) => {
      const normalizedRequest = basePath ? rewriteRequestBasePath(request, basePath) : request;
      return handleFetchWithEnv(normalizedRequest, env);
    };

    const listener = getRequestListener(fetchWithBindings, {
      // Never monkey-patch Node's global Request / Response classes
      overrideGlobalObjects: false,
      errorHandler(error) {
        strapi.log.error(error);
        return new Response('Internal Server Error', { status: 500 });
      },
    });

    return (req, res) => {
      listener(req, res);
    };
  };

  // Lazy Node HTTP server — built strictly on top of Strapi's public `toNodeHandler` + `attachUpgradeHandlers`
  let httpServer: Modules.Server.HTTPServer | undefined;
  const getHttpServer = (): Modules.Server.HTTPServer => {
    if (!httpServer) {
      httpServer = createHTTPServer(strapi, toNodeHandler());
      attachUpgradeHandlers(httpServer);
    }
    return httpServer;
  };

  const server: Modules.Server.Server = {
    app,
    router,

    get httpServer() {
      return getHttpServer();
    },

    api(name) {
      return apis[name];
    },

    use(...args) {
      app.use(...args);
      return this;
    },

    route(route) {
      routeRegistry.add(route);
      return this;
    },

    replaceRoute(method, path, route) {
      routeRegistry.replace(method, path, route);
      return this;
    },

    useHttp(
      pathOrMiddleware: string | Modules.Http.HttpMiddleware,
      maybeMiddleware?: Modules.Http.HttpMiddleware
    ) {
      if (typeof pathOrMiddleware === 'function') {
        routeRegistry.use(pathOrMiddleware);
      } else if (maybeMiddleware) {
        routeRegistry.use(pathOrMiddleware, maybeMiddleware);
      }
      return this;
    },

    routes(routes: Core.Router | Omit<Core.Route, 'info'>[]) {
      if (!Array.isArray(routes) && routes.type) {
        const api = apis[routes.type];
        if (!api) {
          throw new Error(`API ${routes.type} not found. Possible APIs are ${Object.keys(apis)}`);
        }

        apis[routes.type].routes(routes);
        return this;
      }

      routeManager.addRoutes(routes, router);
      return this;
    },

    mount() {
      if (state.mounted) {
        return this;
      }

      state.mounted = true;

      Object.values(apis).forEach((api) => api.mount(router));
      app.use(router.routes()).use(router.allowedMethods());

      return this;
    },

    initRouting() {
      registerAllRoutes(strapi);
      markRoutesRegistered(strapi);

      return this;
    },

    async initMiddlewares() {
      await registerApplicationMiddlewares(strapi);

      return this;
    },

    fetch: handleFetch,

    createFetchHandler,

    toNodeHandler,

    upgrade(path, handler) {
      upgradeHandlers.set(validateStrapiRoutePath(path), handler);
      return this;
    },

    attachUpgradeHandlers,

    listHttpRoutes() {
      return routeRegistry.list();
    },

    listRoutes() {
      return [...router.stack];
    },

    listen(...args: any[]) {
      if (!state.mounted) {
        this.mount();
      }

      return getHttpServer().listen(...args);
    },

    async destroy() {
      if (httpServer) {
        await httpServer.destroy();
        httpServer = undefined;
      }
    },
  };

  return server;
};

export { createServer };
