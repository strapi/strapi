import { has } from 'lodash';
import compose from 'koa-compose';
import type { Core, Modules } from '@strapi/types';

import { createRouteManager } from './routing';
import { createRouteRegistry, type RouteRegistry } from './route-registry';
import { wrapMiddlewareForWebResponse } from './http-context';
import { warnLateRegistration } from '../../utils/late-registration';

interface Options {
  prefix?: string;
  type?: string;
}

/** The routes of a router or an array of routes, each with the path the API serves it at. */
const routePathsOf = (apiPrefix: string, routes: Core.Router | Core.RouteInput[]) => {
  if (Array.isArray(routes)) {
    return routes.map((route) => ({ route, path: `${apiPrefix}${route.path}` }));
  }

  return (routes.routes ?? []).map((route) => {
    // Same rule as the route manager: a route with a `config.prefix` skips the router prefix
    const routerPrefix = has(route.config, 'prefix') ? '' : (routes.prefix ?? '');

    return { route, path: `${apiPrefix}${routerPrefix}${route.path}` };
  });
};

const createAPI = (strapi: Core.Strapi, opts: Options = {}): Modules.Server.API => {
  const { prefix, type } = opts;

  const apiRegistry = createRouteRegistry();
  const apiMiddlewares: Modules.Http.HttpMiddleware[] = [];
  const routeManager = createRouteManager(strapi, { type, prefix });

  const state = {
    mounted: false,
  };

  /**
   * Development only: warns once per route added after `mount()`. `mount()` copies the routes of
   * this API into the root registry, so routes added afterwards are never served.
   */
  const warnAboutRoutesAddedAfterMount = (routes: Core.Router | Core.RouteInput[]) => {
    for (const { route, path } of routePathsOf(prefix ?? '', routes)) {
      const name = `${route.method} ${path}`;

      warnLateRegistration(strapi, {
        surface: 'server-api-routes',
        key: JSON.stringify([type, name]),
        subject: `Route "${name}" of the ${type} API`,
        closedBy:
          'the server mounted the API routers (server.mount(), when the server starts listening)',
        effect: 'Strapi does not serve it',
        registerIn:
          'before the server starts listening, for example from a register or bootstrap function',
      });
    }
  };

  return {
    listRoutes() {
      return apiRegistry.list();
    },

    use(fn: Modules.Http.HttpMiddleware) {
      apiMiddlewares.push(wrapMiddlewareForWebResponse(fn));
      return this;
    },

    routes(routes: Core.Router | Omit<Core.Route, 'info'>[]) {
      routeManager.addRoutes(routes, apiRegistry);

      if (state.mounted === true) {
        warnAboutRoutesAddedAfterMount(routes);
      }

      return this;
    },

    mount(targetRegistry: RouteRegistry) {
      state.mounted = true;

      for (const entry of apiRegistry.getRoutes()) {
        const handler: Modules.Http.HttpMiddleware =
          apiMiddlewares.length > 0
            ? (compose([
                ...apiMiddlewares,
                entry.handler,
              ] as any) as unknown as Modules.Http.HttpMiddleware)
            : entry.handler;

        targetRegistry.add({
          method: entry.method,
          path: entry.path,
          prefix: undefined,
          info: entry.info,
          route: entry.route,
          handler,
        });
      }

      return this;
    },
  };
};

export { createAPI };
