'use strict';

/**
 * Registers the extra params of create-route.api-test.ts, as a plugin can, and reads the routes that
 * Strapi registered.
 */
module.exports = {
  register({ strapi }) {
    const matchRoute = (route) => route.path.startsWith('/validated-orders');

    strapi.contentAPI.addQueryParams({
      search: { schema: (z) => z.string().max(10).optional(), matchRoute },
      // Required: a route created with createRoute does not parse it, so requests without it pass.
      channel: { schema: (z) => z.string(), matchRoute },
    });
    // No `matchRoute`: merged into the body schema of every content API route, GET included.
    strapi.contentAPI.addInputParams({
      clientMutationId: { schema: (z) => z.string().max(100).optional() },
    });
  },

  actions: {
    route({ strapi }, { path }) {
      const route = strapi.apis['validated-order'].routes['validated-order'].routes.find(
        (candidate) => candidate.path === path
      );
      const json = route.request?.body?.['application/json'];

      return {
        keys: Object.keys(route),
        scope: route.config?.auth?.scope ?? null,
        hasBody: route.request?.body !== undefined,
        jsonBodyKeys: json?.shape === undefined ? null : Object.keys(json.shape),
      };
    },
  },
};
