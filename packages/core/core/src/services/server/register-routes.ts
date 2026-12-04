import _ from 'lodash';
import type { Core } from '@strapi/types';
import { routesOf } from '@strapi/utils';
import { registerOpenAPIRoute } from './openapi';

const createRouteScopeGenerator = (namespace: string) => (route: Core.RouteInput) => {
  const prefix = namespace.endsWith('::') ? namespace : `${namespace}.`;

  if (typeof route.handler === 'string') {
    _.defaultsDeep(route, {
      config: {
        auth: {
          scope: [`${route.handler.startsWith(prefix) ? '' : prefix}${route.handler}`],
        },
      },
    });
  }
};

/**
 * Register all routes
 */
export default (strapi: Core.Strapi) => {
  registerAdminRoutes(strapi);
  registerAPIRoutes(strapi);
  registerPluginRoutes(strapi);
  registerOpenAPIRoute(strapi);
};

/**
 * Register admin routes
 * @param {import('../../').Strapi} strapi
 */
const registerAdminRoutes = (strapi: Core.Strapi) => {
  const generateRouteScope = createRouteScopeGenerator(`admin::`);

  // Instantiate function-like routers
  // Mutate admin.routes in-place and make sure router factories are instantiated correctly
  strapi.admin.routes = instantiateRouterInputs(strapi.admin.routes, strapi);

  for (const router of Object.values(strapi.admin.routes)) {
    router.type = router.type || 'admin';
    router.prefix = router.prefix || `/admin`;
    router.routes.forEach((route) => {
      generateRouteScope(route);
      route.info = { pluginName: 'admin' };
    });
    strapi.server.routes(router);
  }
};

/**
 * A plugin router file may export an array of routes: wrap it, so that it is served as an admin
 * router under the plugin prefix rather than on the root router. Its routes carry their info, as
 * registration sets it, so that the wrapped router is a router from the start.
 */
export const toPluginRouter = (
  router: Core.Router | Core.RouteInput[],
  pluginName: string
): Core.Router => {
  if (Array.isArray(router) === false) {
    return router;
  }

  return {
    type: 'admin',
    // Same route objects, mutated in place, in a new array
    routes: router.map((route) => Object.assign(route, { info: { pluginName } })),
  };
};

/**
 * Register plugin routes
 * @param {import('../../').Strapi} strapi
 */
const registerPluginRoutes = (strapi: Core.Strapi) => {
  for (const pluginName of Object.keys(strapi.plugins)) {
    const plugin = strapi.plugins[pluginName];

    const generateRouteScope = createRouteScopeGenerator(`plugin::${pluginName}`);

    if (Array.isArray(plugin.routes)) {
      // Same route objects, mutated in place: the plugin keeps its array
      const routes = plugin.routes.map((route) => {
        generateRouteScope(route);
        return Object.assign(route, { info: { pluginName } });
      });

      // An array of routes is an admin router: content API extra params do not apply to it
      strapi.server.routes({
        type: 'admin',
        prefix: `/${pluginName}`,
        routes,
      });
    } else {
      // Instantiate function-like routers
      // Mutate plugin.routes in-place and make sure router factories are instantiated correctly
      const routers = _.mapValues(instantiateRouterInputs(plugin.routes, strapi), (router) =>
        toPluginRouter(router, pluginName)
      );
      plugin.routes = routers;

      for (const router of Object.values(routers)) {
        router.type = router.type ?? 'admin';
        router.prefix = router.prefix ?? `/${pluginName}`;
        // A router file may export an object without routes, e.g. `module.exports = {}`
        const routes = routesOf(router);
        routes.forEach((route) => {
          generateRouteScope(route);
          route.info = { pluginName };
        });
        // Extra params from contentAPI.addQueryParams/addInputParams are for content API routes only
        if (router.type === 'content-api') {
          strapi.contentAPI.applyExtraParamsToRoutes(routes);
        }

        strapi.server.routes(router);
      }
    }
  }
};

/**
 * Register api routes
 */
const registerAPIRoutes = (strapi: Core.Strapi) => {
  for (const apiName of Object.keys(strapi.apis)) {
    const api = strapi.api(apiName);

    const generateRouteScope = createRouteScopeGenerator(`api::${apiName}`);

    // Mutate api.routes in-place and make sure router factories are instantiated correctly
    const routers = instantiateRouterInputs(api.routes, strapi);
    api.routes = routers;

    for (const router of Object.values(routers)) {
      // TODO: remove once auth setup
      // pass meta down to compose endpoint
      // An API router file may export an array of routes: it gets the `type` too, and the server
      // registers its routes as they are, on the root router.
      Object.assign(router, { type: 'content-api' });

      if (Array.isArray(router) === false) {
        router.routes?.forEach((route) => {
          generateRouteScope(route);
          route.info = { apiName };
        });
        strapi.contentAPI.applyExtraParamsToRoutes(router.routes ?? []);
      }

      strapi.server.routes(router);
    }
  }
};

/**
 * Calls the router factories with `{ strapi }`; router objects and arrays of routes stay as they are.
 *
 * The routers are typed as built (`Core.Router`): the callers set the `type`, `prefix` and route
 * `info` it declares before they pass them on. An array of routes stays an array.
 */
const instantiateRouterInputs = <TRouter extends Core.ModuleRouter | Core.RouteInput[]>(
  routers: Record<string, TRouter>,
  strapi: Core.Strapi
): Record<string, Core.Router | Extract<TRouter, Core.RouteInput[]>> => {
  const entries = Object.entries(routers);

  return entries.reduce((record, [key, inputOrCallback]) => {
    const isCallback = typeof inputOrCallback === 'function';

    return { ...record, [key]: isCallback ? inputOrCallback({ strapi }) : inputOrCallback };
  }, {});
};
