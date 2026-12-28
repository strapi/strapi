'use strict';

const path = require('node:path');

// `zod/v4`, the copy that @strapi/utils, and so Strapi, uses.
const z = require(
  require.resolve('zod/v4', {
    paths: [path.dirname(require.resolve('@strapi/utils/package.json'))],
  })
);

/**
 * The routes the tests give `strapi.contentAPI.sanitize.input()`, by the source of their body
 * schema: a Zod schema can't be sent from the test.
 */
const routes = {
  'body: { name: z.string(), clientMutationId: z.string().transform((s) => s.trim()) }': () => ({
    request: {
      body: {
        'application/json': z.object({
          name: z.string(),
          clientMutationId: z.string().transform((s) => s.trim()),
        }),
      },
    },
  }),
  'body: { name: z.string(), clientMutationIdEmpty: z.string().min(1) }': () => ({
    request: {
      body: {
        'application/json': z.object({
          name: z.string(),
          clientMutationIdEmpty: z.string().min(1),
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
    sanitizeInput({ strapi }, { uid, input, options }) {
      return strapi.contentAPI.sanitize.input(input, strapi.contentType(uid), withRoute(options));
    },
    sanitizeQuery({ strapi }, { uid, query, options }) {
      return strapi.contentAPI.sanitize.query(query, strapi.contentType(uid), options);
    },
  },
};
