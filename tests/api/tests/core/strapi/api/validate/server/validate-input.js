'use strict';

const path = require('node:path');

// `zod/v4`, the copy that @strapi/utils, and so Strapi, uses.
const z = require(
  require.resolve('zod/v4', {
    paths: [path.dirname(require.resolve('@strapi/utils/package.json'))],
  })
);

/**
 * The routes the tests give `strapi.contentAPI.validate.input()`, by the source of their body
 * schema: a Zod schema can't be sent from the test.
 */
const routes = {
  'body: { name: z.string(), clientMutationId: z.string().optional() }': () => ({
    request: {
      body: {
        'application/json': z.object({
          name: z.string(),
          clientMutationId: z.string().optional(),
        }),
      },
    },
  }),
  'body: { name: z.string(), clientMutationIdFail: z.string() }': () => ({
    request: {
      body: {
        'application/json': z.object({
          name: z.string(),
          clientMutationIdFail: z.string(),
        }),
      },
    },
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
    validateInput({ strapi }, { uid, input, options }) {
      return strapi.contentAPI.validate.input(input, strapi.contentType(uid), withRoute(options));
    },
  },
};
