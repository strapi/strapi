'use strict';

const path = require('node:path');

// `zod/v4`, the copy that @strapi/utils, and so Strapi, uses.
const z = require(
  require.resolve('zod/v4', {
    paths: [path.dirname(require.resolve('@strapi/utils/package.json'))],
  })
);

/**
 * The routes the tests give `strapi.contentAPI.validate.query()` and `sanitize.query()`, by the
 * source of their query schema: a Zod schema can't be sent from the test.
 */
const routes = {
  'query: { search: z.string() }': () => ({ request: { query: { search: z.string() } } }),
  'query: { searchFail: z.string() }': () => ({ request: { query: { searchFail: z.string() } } }),
  'query: { searchSanitize: z.string().transform((s) => s.trim()) }': () => ({
    request: { query: { searchSanitize: z.string().transform((s) => s.trim()) } },
  }),
};

/** The options of the test, with the route it names. */
const withRoute = (options) => {
  if (options?.route === undefined) {
    return options;
  }
  const route = routes[options.route];
  if (route === undefined) {
    throw new Error(`Unknown route "${options.route}"`);
  }
  return { ...options, route: route() };
};

module.exports = {
  actions: {
    validateQuery({ strapi }, { uid, query, options }) {
      return strapi.contentAPI.validate.query(query, strapi.contentType(uid), withRoute(options));
    },

    sanitizeQuery({ strapi }, { uid, query, options }) {
      return strapi.contentAPI.sanitize.query(query, strapi.contentType(uid), withRoute(options));
    },

    setConfig({ strapi }, { path: configPath, value }) {
      strapi.config.set(configPath, value);
    },

    // In an object: JSON has no `undefined`, and the test tells it from `null`.
    getConfig({ strapi }, { path: configPath }) {
      return { value: strapi.config.get(configPath) };
    },

    addQueryAndInputParams({ strapi }) {
      strapi.contentAPI.addQueryParams({
        extraParam: {
          schema: (zInstance) => zInstance.string().max(200).optional(),
          matchRoute: (route) => route.method === 'GET' && route.path === '/documents',
        },
      });
      strapi.contentAPI.addInputParams({
        clientMutationId: {
          schema: (zInstance) => zInstance.string().max(100).optional(),
          matchRoute: (route) => route.method === 'POST' && route.path === '/documents',
        },
      });
    },

    applyExtraParamsToAllRouters({ strapi }) {
      for (const apiName of Object.keys(strapi.apis)) {
        const api = strapi.api(apiName);
        const routers = api.routes ?? {};
        for (const router of Object.values(routers)) {
          if (router.routes && Array.isArray(router.routes)) {
            strapi.contentAPI.applyExtraParamsToRoutes(router.routes);
          }
        }
      }
    },
  },
};
