import type * as http from 'node:http';
import type { Duplex } from 'node:stream';
import compose from 'koa-compose';
import type { Core, Modules } from '@strapi/types';

import { createHTTPServer, type Server as HTTPServer } from './http-server';
import { createRouteManager } from './routing';
import { createAdminAPI } from './admin-api';
import { createContentAPI } from './content-api';
import registerAllRoutes from './register-routes';
import { markRoutesRegistered } from './routes-registration';
import registerApplicationMiddlewares from './register-middlewares';
import createKoaApp from './koa';
import {
  compileRoutePattern,
  compareSegmentSpecificity,
  createRouteRegistry,
  MalformedRouteParamError,
  matchCompiledSegments,
  normalizeRoutePath,
  splitNormalizedPath,
  type CompiledSegment,
  type RouteRegistry,
} from './route-registry';
import { createKoaRouteDispatchMiddleware } from './route-matchers';
import { attachHttpContextToKoa, wrapMiddlewareForWebResponse } from './http-context';
import {
  createKoaFetchHandler,
  normalizeBasePath,
  stripBasePathFromPathname,
} from './fetch-bridge';
import requestCtx from '../request-context';

type HttpMethod = Modules.Http.HttpMethod;
type HttpMiddleware = Modules.Http.HttpMiddleware;
type UpgradeHandler = Modules.Server.UpgradeHandler;
type UpgradeContext = Modules.Server.UpgradeContext;

interface CompiledUpgradeEntry {
  path: string;
  segments: CompiledSegment[];
  handler: UpgradeHandler;
}

const createNotFoundJsonBody = () =>
  JSON.stringify({
    data: null,
    error: {
      status: 404,
      name: 'NotFoundError',
      message: 'Not Found',
      details: {},
    },
  });

const writeUpgradeHttpError = (
  socket: Duplex,
  status: number,
  statusText: string,
  name: string,
  message: string
) => {
  if (socket.destroyed || !socket.writable) {
    return;
  }

  const body = JSON.stringify({
    data: null,
    error: {
      status,
      name,
      message,
      details: {},
    },
  });

  const response = [
    `HTTP/1.1 ${status} ${statusText}`,
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    '',
    body,
  ].join('\r\n');

  const timer = setTimeout(() => {
    if (!socket.destroyed) {
      socket.destroy();
    }
  }, 2_000);
  timer.unref?.();

  socket.once('close', () => clearTimeout(timer));
  socket.end(response);
};

const resolveProxyTrust = (strapi: Core.Strapi): boolean => {
  const trust = strapi.config.get<boolean | undefined>('server.proxy.trust');
  if (trust !== undefined) {
    return Boolean(trust);
  }

  const legacyKoa = strapi.config.get<boolean | undefined>('server.proxy.koa');
  if (legacyKoa !== undefined) {
    strapi.log.warn(
      '`server.proxy.koa` is deprecated and will be removed in a future release. Use `server.proxy.trust` instead.'
    );
    return Boolean(legacyKoa);
  }

  const rawProxy = strapi.config.get<Core.Config.Server['proxy']>('server.proxy');
  if (typeof rawProxy === 'boolean') {
    return rawProxy;
  }

  if (rawProxy && typeof rawProxy === 'object') {
    if (rawProxy.trust !== undefined) {
      return Boolean(rawProxy.trust);
    }

    if (rawProxy.koa !== undefined) {
      strapi.log.warn(
        '`server.proxy.koa` is deprecated and will be removed in a future release. Use `server.proxy.trust` instead.'
      );
      return Boolean(rawProxy.koa);
    }
  }

  return false;
};

/**
 * Thin `@deprecated` compatibility shim for `strapi.server.router` (`i18n`, `review-workflows`,
 * `vite/watch.ts`, etc.). Forwards all route registrations, scoped middlewares, and `stack`
 * inspection/splicing directly to the unified `RouteRegistry`.
 */
const createDeprecatedRouterShim = (routeRegistry: RouteRegistry) => {
  let cachedVersion = -1;
  let cachedStack: Modules.Http.RouteDescriptor[] = [];

  const syncStack = () => {
    if (cachedVersion !== routeRegistry.version) {
      cachedStack = routeRegistry.getRoutes().map((entry) => entry.descriptor);
      cachedVersion = routeRegistry.version;
    }
    return cachedStack;
  };

  const stackProxy = new Proxy([] as Modules.Http.RouteDescriptor[], {
    get(_target, prop, receiver) {
      const current = syncStack();
      if (prop === 'splice') {
        return (start: number, deleteCount?: number) => {
          const removed = routeRegistry.removeAt(start, deleteCount);
          syncStack();
          return removed.map((entry) => entry.descriptor);
        };
      }
      const value = Reflect.get(current, prop, receiver);
      return typeof value === 'function' ? value.bind(current) : value;
    },
    ownKeys() {
      return Reflect.ownKeys(syncStack());
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Reflect.getOwnPropertyDescriptor(syncStack(), prop);
    },
  });

  const registerMethod =
    (method: HttpMethod) =>
    (path: string, ...fns: HttpMiddleware[]) => {
      const wrapped = fns.map((fn) => wrapMiddlewareForWebResponse(fn));
      const handler: HttpMiddleware =
        wrapped.length === 1 ? wrapped[0] : (compose(wrapped as any) as unknown as HttpMiddleware);

      routeRegistry.add({
        method,
        path,
        handler,
      });
      return routerShim;
    };

  const routerShim = {
    get stack() {
      return stackProxy;
    },

    use(patternOrMiddleware: string | HttpMiddleware, ...fns: HttpMiddleware[]) {
      if (typeof patternOrMiddleware === 'string') {
        for (const fn of fns) {
          routeRegistry.use(patternOrMiddleware, wrapMiddlewareForWebResponse(fn));
        }
      } else {
        routeRegistry.use(wrapMiddlewareForWebResponse(patternOrMiddleware));
        for (const fn of fns) {
          routeRegistry.use(wrapMiddlewareForWebResponse(fn));
        }
      }
      return routerShim;
    },

    get: registerMethod('GET'),
    post: registerMethod('POST'),
    put: registerMethod('PUT'),
    patch: registerMethod('PATCH'),
    delete: registerMethod('DELETE'),
    del: registerMethod('DELETE'),
    head: registerMethod('HEAD'),
    options: registerMethod('OPTIONS'),
    all: registerMethod('ALL'),
  };

  return routerShim;
};

const createServer = (strapi: Core.Strapi): Modules.Server.Server => {
  const app = createKoaApp({
    proxy: resolveProxyTrust(strapi),
    proxyIpHeader: strapi.config.get('server.proxy.ipHeader'),
    maxIpsCount: strapi.config.get('server.proxy.maxIpsCount'),
    keys: strapi.config.get('server.app.keys'),
  });

  // Attach Strapi v6 HttpContext helpers + AsyncLocalStorage once per request,
  // before all global middlewares and unified RouteRegistry dispatch.
  app.use(async (ctx, next) => {
    const cleanup = attachHttpContextToKoa(ctx);
    try {
      await requestCtx.run(ctx as unknown as Modules.Http.HttpContext, () => next());
    } finally {
      cleanup();
    }
  });

  // Single unified Strapi-owned RouteRegistry (mounted inside Koa's middleware stack in `mount()`).
  const routeRegistry = createRouteRegistry();

  // Native framework-agnostic `/_health` route inside the unified pipeline
  const healthHandler: HttpMiddleware = (ctx) => {
    ctx.set('strapi', 'You are so French!');
    ctx.status = 204;
  };
  routeRegistry.add({
    method: 'ALL',
    path: '/_health',
    info: { type: 'internal' },
    route: {
      method: 'ALL',
      path: '/_health',
      handler: healthHandler,
      info: { type: 'internal' },
      config: { auth: false },
    },
    handler: healthHandler,
  });

  const router = createDeprecatedRouterShim(routeRegistry);
  const routeManager = createRouteManager(strapi);

  const apis: Record<string, Modules.Server.API> = {
    'content-api': createContentAPI(strapi),
    admin: createAdminAPI(strapi),
  };

  const state = {
    mounted: false,
  };

  const upgradeHandlers: CompiledUpgradeEntry[] = [];
  const attachedUpgradeServers = new WeakMap<http.Server, () => void>();
  const activeUpgradeDetachers = new Set<() => void>();
  const activeUpgradeSockets = new Set<Duplex>();

  let httpServer: HTTPServer | undefined;
  let destroyed = false;
  let serverReadyEmitted = false;
  let defaultFetchHandler: Modules.Http.FetchHandler | undefined;

  const resolveDefaultBasePath = (): string =>
    normalizeBasePath(strapi.config.get<string>('server.basePath', ''));

  const emitServerReady = (): void => {
    if (serverReadyEmitted) {
      return;
    }
    serverReadyEmitted = true;

    const promise = strapi.eventHub?.emit('server.ready');
    if (promise && typeof promise.catch === 'function') {
      promise.catch((error) => {
        strapi.log.error(error);
      });
    }
  };

  const mountRoutes = (): void => {
    if (state.mounted) {
      return;
    }
    state.mounted = true;

    Object.values(apis).forEach((api) => api.mount(routeRegistry));
    app.use(createKoaRouteDispatchMiddleware(routeRegistry));
  };

  const toFetchHandler = (
    options?: Modules.Http.FetchHandlerOptions
  ): Modules.Http.FetchHandler => {
    mountRoutes();

    const effectiveBasePath = normalizeBasePath(
      options?.basePath !== undefined ? options.basePath : resolveDefaultBasePath()
    );

    const bridgeHandler = createKoaFetchHandler(app, {
      basePath: effectiveBasePath,
      stripBasePath: options?.stripBasePath,
      getClientInfo: options?.getClientInfo,
    });

    return (request: Request): Promise<Response> => {
      emitServerReady();
      return bridgeHandler(request);
    };
  };

  // Bound function so `const { fetch } = strapi.server` / `export const GET = strapi.server.fetch`
  // works with zero `this` binding issues.
  const fetch: Modules.Http.FetchHandler = (request: Request): Promise<Response> => {
    if (!defaultFetchHandler) {
      defaultFetchHandler = toFetchHandler();
    }
    return defaultFetchHandler(request);
  };

  const toNodeHandler = (options?: Modules.Server.NodeHandlerOptions): http.RequestListener => {
    mountRoutes();

    const effectiveBasePath = normalizeBasePath(
      options?.basePath !== undefined ? options.basePath : resolveDefaultBasePath()
    );
    const shouldStripBasePath = options?.stripBasePath ?? true;

    let koaCallback: http.RequestListener | undefined;

    return (req: http.IncomingMessage, res: http.ServerResponse) => {
      emitServerReady();

      if (!koaCallback) {
        koaCallback = app.callback();
      }

      const originalUrl = req.url ?? '/';
      const reqWithMeta = req as http.IncomingMessage & {
        baseUrl?: string;
        originalUrl?: string;
        __strapiOriginalUrl?: string;
        __strapiBasePath?: string;
      };

      if (!effectiveBasePath) {
        reqWithMeta.__strapiBasePath = '';
        koaCallback(req, res);
        return;
      }

      let expressAlreadyStripped = false;
      if (typeof reqWithMeta.baseUrl === 'string' && reqWithMeta.baseUrl) {
        try {
          expressAlreadyStripped = normalizeBasePath(reqWithMeta.baseUrl) === effectiveBasePath;
        } catch {
          expressAlreadyStripped = false;
        }
      }

      if (!shouldStripBasePath || expressAlreadyStripped) {
        reqWithMeta.__strapiBasePath = effectiveBasePath;
        if (typeof reqWithMeta.originalUrl === 'string' && reqWithMeta.originalUrl) {
          reqWithMeta.__strapiOriginalUrl = reqWithMeta.originalUrl;
        }
        koaCallback(req, res);
        return;
      }

      const queryIdx = originalUrl.indexOf('?');
      const rawPathname = queryIdx === -1 ? originalUrl : originalUrl.slice(0, queryIdx);
      const search = queryIdx === -1 ? '' : originalUrl.slice(queryIdx);

      let resolvedPathname: string;
      try {
        const safeRawPath = rawPathname.startsWith('/') ? rawPathname : `/${rawPathname}`;
        resolvedPathname = new URL(`http://localhost${safeRawPath}`).pathname;
      } catch {
        const body = createNotFoundJsonBody();
        res.statusCode = 404;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('content-length', Buffer.byteLength(body));
        res.end(body);
        return;
      }

      const { matched, strippedPathname } = stripBasePathFromPathname(
        resolvedPathname,
        effectiveBasePath,
        true
      );

      if (!matched) {
        const body = createNotFoundJsonBody();
        res.statusCode = 404;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('content-length', Buffer.byteLength(body));
        res.end(body);
        return;
      }

      req.url = `${strippedPathname}${search}`;
      reqWithMeta.__strapiOriginalUrl = originalUrl;
      reqWithMeta.__strapiBasePath = effectiveBasePath;

      let restored = false;
      const restore = () => {
        if (restored) {
          return;
        }
        restored = true;
        req.url = originalUrl;
      };

      res.prependOnceListener('finish', restore);
      res.prependOnceListener('close', restore);

      koaCallback(req, res);
    };
  };

  const attachUpgradeHandlers = (
    nodeServer: http.Server,
    options?: Modules.Server.AttachUpgradeOptions
  ): (() => void) => {
    const existingDetach = attachedUpgradeServers.get(nodeServer);
    if (existingDetach) {
      return existingDetach;
    }

    const effectiveBasePath = normalizeBasePath(
      options?.basePath !== undefined ? options.basePath : resolveDefaultBasePath()
    );
    const onUnmatched = options?.onUnmatched ?? 'ignore';

    const onUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      const rawUrl = req.url ?? '';

      // Reject protocol-relative targets (`//evil.com/...`)
      if (/^\/\//.test(rawUrl)) {
        writeUpgradeHttpError(socket, 400, 'Bad Request', 'BadRequestError', 'Invalid upgrade URL');
        return;
      }

      // Require GET + Upgrade header
      if (req.method?.toUpperCase() !== 'GET' || !req.headers.upgrade) {
        if (onUnmatched === 'reject') {
          writeUpgradeHttpError(
            socket,
            400,
            'Bad Request',
            'BadRequestError',
            'Invalid upgrade request'
          );
        }
        return;
      }

      const queryIdx = rawUrl.indexOf('?');
      const rawPathname = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx);

      let resolvedPathname: string;
      try {
        const safeRawPath = rawPathname.startsWith('/') ? rawPathname : `/${rawPathname}`;
        resolvedPathname = new URL(`http://localhost${safeRawPath}`).pathname;
      } catch {
        writeUpgradeHttpError(socket, 400, 'Bad Request', 'BadRequestError', 'Invalid upgrade URL');
        return;
      }

      let matchPathname = resolvedPathname;
      if (effectiveBasePath) {
        const { matched, strippedPathname } = stripBasePathFromPathname(
          resolvedPathname,
          effectiveBasePath,
          true
        );
        if (!matched) {
          if (onUnmatched === 'reject') {
            writeUpgradeHttpError(socket, 404, 'Not Found', 'NotFoundError', 'Not Found');
          }
          return;
        }
        matchPathname = strippedPathname;
      }

      const normalizedMatchPath = normalizeRoutePath(matchPathname);
      const pathSegments = splitNormalizedPath(normalizedMatchPath);

      let matchedEntry: CompiledUpgradeEntry | undefined;
      let matchedParams: Record<string, string> = {};

      for (const entry of upgradeHandlers) {
        try {
          const params = matchCompiledSegments(entry.segments, pathSegments, false);
          if (params !== null) {
            matchedEntry = entry;
            matchedParams = params;
            break;
          }
        } catch (error) {
          if (error instanceof MalformedRouteParamError) {
            writeUpgradeHttpError(socket, 400, 'Bad Request', 'BadRequestError', error.message);
            return;
          }
          throw error;
        }
      }

      if (!matchedEntry) {
        if (onUnmatched === 'reject') {
          writeUpgradeHttpError(socket, 404, 'Not Found', 'NotFoundError', 'Not Found');
        }
        return;
      }

      // Attach socket error listener BEFORE any async work so ECONNRESET during auth
      // cannot crash the host process with an uncaught 'error' event.
      const onSocketError = (err: Error) => {
        strapi.log.debug?.(`Upgrade socket error on ${normalizedMatchPath}: ${err.message}`);
      };
      socket.on('error', onSocketError);

      activeUpgradeSockets.add(socket);
      socket.once('close', () => {
        activeUpgradeSockets.delete(socket);
        socket.off('error', onSocketError);
      });

      // Track whether any bytes (e.g. `101 Switching Protocols` or a handler-written HTTP error)
      // have been written to the socket so post-upgrade async rejections never corrupt live frames.
      let responseStarted = false;
      const originalWrite = socket.write.bind(socket);
      socket.write = ((...args: Parameters<typeof socket.write>) => {
        responseStarted = true;
        return originalWrite(...args);
      }) as typeof socket.write;

      const ctx: UpgradeContext = {
        params: matchedParams,
        path: normalizedMatchPath,
        server: nodeServer,
      };

      Promise.resolve()
        .then(() => matchedEntry!.handler(req, socket, head, ctx))
        .catch((error) => {
          strapi.log.error(error);
          if (!responseStarted) {
            writeUpgradeHttpError(
              socket,
              500,
              'Internal Server Error',
              'InternalServerError',
              'Internal Server Error'
            );
          } else if (!socket.destroyed) {
            socket.destroy();
          }
        });
    };

    let detached = false;
    const detach = () => {
      if (detached) {
        return;
      }
      detached = true;
      nodeServer.off('upgrade', onUpgrade);
      attachedUpgradeServers.delete(nodeServer);
      activeUpgradeDetachers.delete(detach);
    };

    nodeServer.on('upgrade', onUpgrade);
    attachedUpgradeServers.set(nodeServer, detach);
    activeUpgradeDetachers.add(detach);

    return detach;
  };

  const getHttpServer = (): HTTPServer => {
    if (httpServer) {
      return httpServer;
    }

    if (destroyed) {
      throw new Error('Cannot access strapi.server.httpServer after server.destroy().');
    }

    httpServer = createHTTPServer(strapi, toNodeHandler({ stripBasePath: true }));
    attachUpgradeHandlers(httpServer, { onUnmatched: 'reject' });
    httpServer.once('listening', emitServerReady);

    return httpServer;
  };

  const server: Modules.Server.Server = {
    app,
    router,

    get httpServer() {
      return getHttpServer();
    },

    fetch,
    toFetchHandler,
    toNodeHandler,

    api(name: string) {
      return apis[name];
    },

    use(patternOrMiddleware: string | HttpMiddleware, ...rest: HttpMiddleware[]) {
      if (typeof patternOrMiddleware === 'string') {
        for (const fn of rest) {
          routeRegistry.use(patternOrMiddleware, wrapMiddlewareForWebResponse(fn));
        }
      } else {
        app.use(wrapMiddlewareForWebResponse(patternOrMiddleware) as any);
        for (const fn of rest) {
          app.use(wrapMiddlewareForWebResponse(fn) as any);
        }
      }
      return this;
    },

    routes(routes: Core.Router | Core.Route[] | Omit<Core.Route, 'info'>[]) {
      if (!Array.isArray(routes) && routes.type) {
        const api = apis[routes.type];
        if (!api) {
          throw new Error(`API ${routes.type} not found. Possible APIs are ${Object.keys(apis)}`);
        }

        apis[routes.type].routes(routes);
        return this;
      }

      routeManager.addRoutes(routes, routeRegistry);
      return this;
    },

    replaceRoute(method: HttpMethod, path: string, route: Core.Route) {
      const compiled = routeManager.compileRoute(route);
      routeRegistry.replace(method, path, compiled);
      return this;
    },

    matchRoute(method: string, path: string): Modules.Http.MatchedRoute | undefined {
      try {
        const res = routeRegistry.match(method, path);
        if (!res?.matched || !res.entry) {
          return undefined;
        }
        return {
          route: res.entry.route,
          params: res.params,
          path: res.path,
        };
      } catch (error) {
        if (error instanceof MalformedRouteParamError) {
          return undefined;
        }
        throw error;
      }
    },

    upgrade(path: string, handler: UpgradeHandler) {
      const { normalized, segments } = compileRoutePattern(path);

      if (upgradeHandlers.some((entry) => entry.path === normalized)) {
        throw new Error(`Duplicate upgrade handler registered for path "${normalized}".`);
      }

      upgradeHandlers.push({
        path: normalized,
        segments,
        handler,
      });

      // Deterministic specificity ordering: static > mixed > :param > :param? > *
      upgradeHandlers.sort((a, b) => compareSegmentSpecificity(b.segments, a.segments));

      return this;
    },

    attachUpgradeHandlers,

    mount() {
      mountRoutes();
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

    listRoutes() {
      const httpRoutes = routeRegistry.list();
      if (upgradeHandlers.length === 0) {
        return httpRoutes;
      }

      const upgradeRoutes: Modules.Http.RouteDescriptor[] = upgradeHandlers.map((entry) => ({
        method: 'GET',
        methods: ['GET'],
        path: entry.path,
        info: { type: 'upgrade' },
      }));

      return [...httpRoutes, ...upgradeRoutes];
    },

    listen(...args: any[]) {
      mountRoutes();

      return getHttpServer().listen(...args);
    },

    async destroy() {
      for (const detach of Array.from(activeUpgradeDetachers)) {
        detach();
      }

      for (const socket of Array.from(activeUpgradeSockets)) {
        if (!socket.destroyed) {
          socket.destroy();
        }
        activeUpgradeSockets.delete(socket);
      }

      destroyed = true;

      if (httpServer) {
        await httpServer.destroy();
      }
    },
  };

  return server;
};

export { createServer };
