import compose from 'koa-compose';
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
  createRouteRegistry,
  MalformedRouteParamError,
  type RouteRegistry,
} from './route-registry';
import { createKoaRouteDispatchMiddleware } from './route-matchers';
import { attachHttpContextToKoa, wrapMiddlewareForWebResponse } from './http-context';
import requestCtx from '../request-context';

type HttpMethod = Modules.Http.HttpMethod;
type HttpMiddleware = Modules.Http.HttpMiddleware;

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
  const httpServer = createHTTPServer(strapi, app);

  const apis: Record<string, Modules.Server.API> = {
    'content-api': createContentAPI(strapi),
    admin: createAdminAPI(strapi),
  };

  const state = {
    mounted: false,
  };

  return {
    app,
    router,
    httpServer,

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

    mount() {
      if (state.mounted) {
        return this;
      }
      state.mounted = true;

      Object.values(apis).forEach((api) => api.mount(routeRegistry));
      app.use(createKoaRouteDispatchMiddleware(routeRegistry));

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
      return routeRegistry.list();
    },

    listen(...args: any[]) {
      if (!state.mounted) {
        this.mount();
      }

      return httpServer.listen(...args);
    },

    async destroy() {
      await httpServer.destroy();
    },
  };
};

export { createServer };
