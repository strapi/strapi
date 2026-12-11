'use strict';

/**
 * Registers the extra params of create-route-helpers.api-test.ts, as a plugin can, and sets the
 * `api.rest.strictParams` config of the running app.
 */
module.exports = {
  register({ strapi }) {
    const matchRoute = (route) => route.path.startsWith('/probe-orders');

    strapi.contentAPI.addQueryParams({
      search: { schema: (z) => z.string().max(5).optional(), matchRoute },
    });
    strapi.contentAPI.addInputParams({
      clientMutationId: { schema: (z) => z.string().max(5).optional(), matchRoute },
    });
  },

  actions: {
    setStrictParams({ strapi }, { value }) {
      strapi.config.set('api.rest.strictParams', value);
    },
  },
};
