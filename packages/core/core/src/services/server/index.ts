import Router from '@koa/router';
import type { Core, Modules } from '@strapi/types';

import { createHTTPServer } from './http-server';
import { createRouteManager } from './routing';
import { createAdminAPI } from './admin-api';
import { createContentAPI } from './content-api';
import registerAllRoutes from './register-routes';
import { markRoutesRegistered } from './routes-registration';
import registerApplicationMiddlewares from './register-middlewares';
import createKoaApp from './koa';
import { createRouteRegistry } from './route-registry';
import { createKoaRegistryMiddleware } from './route-matchers';
import requestCtx from '../request-context';

const createServer = (strapi: Core.Strapi): Modules.Server.Server => {
  const app = createKoaApp({
    proxy: strapi.config.get('server.proxy.koa'),
    proxyIpHeader: strapi.config.get('server.proxy.ipHeader'),
    maxIpsCount: strapi.config.get('server.proxy.maxIpsCount'),
    keys: strapi.config.get('server.app.keys'),
  });

  // Strapi-owned framework-agnostic route registry (compiled via Koa adapter in Layer 1)
  const routeRegistry = createRouteRegistry();

  // Native framework-agnostic `/_health` route — zero Koa or Hono types in the handler
  routeRegistry.add({
    method: 'ALL',
    path: '/_health',
    handler(ctx) {
      ctx.response.set('strapi', 'You are so French!');
      return ctx.response.empty(204);
    },
  });

  app.use(createKoaRegistryMiddleware(routeRegistry));
  app.use((ctx, next) => requestCtx.run(ctx, () => next()));

  const router = new Router();

  const routeManager = createRouteManager(strapi);

  const httpServer = createHTTPServer(strapi, app);

  const apis = {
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

      return httpServer.listen(...args);
    },

    async destroy() {
      await httpServer.destroy();
    },
  };
};

export { createServer };
