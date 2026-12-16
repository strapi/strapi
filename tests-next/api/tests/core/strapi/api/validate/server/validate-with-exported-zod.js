'use strict';

const path = require('node:path');

const { z } = require('@strapi/utils');

// `zod/v4`, the copy that @strapi/utils, and so Strapi, uses.
const internalZ = require(
  require.resolve('zod/v4', {
    paths: [path.dirname(require.resolve('@strapi/utils/package.json'))],
  })
);

/**
 * The extra params the tests give `strapi.contentAPI.addQueryParams()` and `addInputParams()`,
 * by the source of their schema: a Zod schema can't be sent from the test.
 */
const params = {
  'exportedZodSearch: { schema: z.string().max(200).optional() }': () => ({
    exportedZodSearch: { schema: z.string().max(200).optional() },
  }),
  'exportedZodMetadata: { schema: z.object({ clientId: z.string().trim().min(1), enabled: z.boolean().default(true) }) }':
    () => ({
      exportedZodMetadata: {
        schema: z.object({
          clientId: z.string().trim().min(1),
          enabled: z.boolean().default(true),
        }),
      },
    }),
};

/** The routes of the tests, by their source. */
const routes = {
  'GET /api/documents, request: { query: {} }': () => ({
    path: '/api/documents',
    method: 'GET',
    info: { type: 'content-api' },
    request: { query: {} },
  }),
  "POST /api/documents, request: { body: { 'application/json': internalZ.object({ name: internalZ.string().min(1) }) } }":
    () => ({
      path: '/api/documents',
      method: 'POST',
      info: { type: 'content-api' },
      request: {
        body: {
          'application/json': internalZ.object({
            name: internalZ.string().min(1),
          }),
        },
      },
    }),
  'query: { search: z.string().max(500) }': () => ({
    request: { query: { search: z.string().max(500) } },
  }),
  'query: { searchFail: z.string() }': () => ({ request: { query: { searchFail: z.string() } } }),
  "query: { tag: z.enum(['a', 'b']) }": () => ({
    request: { query: { tag: z.enum(['a', 'b']) } },
  }),
  'query: { searchSanitize: z.string().transform((s) => s.trim()) }': () => ({
    request: { query: { searchSanitize: z.string().transform((s) => s.trim()) } },
  }),
  'query: { badNumber: z.number() }': () => ({ request: { query: { badNumber: z.number() } } }),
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

const byName = (table, kind, name) => {
  const build = table[name];
  if (build === undefined) {
    throw new Error(`Unknown ${kind} "${name}"`);
  }
  return build();
};

/** Each route once: `applyExtraParamsToRoutes()` changes it, and a test then uses it. */
const builtRoutes = new Map();

const route = (name) => {
  if (!builtRoutes.has(name)) {
    builtRoutes.set(name, byName(routes, 'route', name));
  }
  return builtRoutes.get(name);
};

/** The options of the test, with the route it names. */
const withRoute = (options) =>
  options?.route === undefined ? options : { ...options, route: route(options.route) };

/** A value as JSON, each Zod schema in it as its type. */
const withSchemaTypes = (value) =>
  JSON.parse(JSON.stringify(value, (_key, item) => (item?._zod ? item._zod.def.type : item)));

module.exports = {
  actions: {
    addQueryParams({ strapi }, { params: name }) {
      strapi.contentAPI.addQueryParams(byName(params, 'params', name));
    },

    addInputParams({ strapi }, { params: name }) {
      strapi.contentAPI.addInputParams(byName(params, 'params', name));
    },

    applyExtraParamsToRoutes({ strapi }, { routes: names }) {
      const applied = names.map(route);
      strapi.contentAPI.applyExtraParamsToRoutes(applied);
      return withSchemaTypes(applied);
    },

    parseBody(_context, { route: name, body }) {
      return route(name).request.body['application/json'].parse(body);
    },

    validateQuery({ strapi }, { uid, query, options }) {
      return strapi.contentAPI.validate.query(query, strapi.contentType(uid), withRoute(options));
    },

    sanitizeQuery({ strapi }, { uid, query, options }) {
      return strapi.contentAPI.sanitize.query(query, strapi.contentType(uid), withRoute(options));
    },

    validateInput({ strapi }, { uid, input, options }) {
      return strapi.contentAPI.validate.input(input, strapi.contentType(uid), withRoute(options));
    },

    sanitizeInput({ strapi }, { uid, input, options }) {
      return strapi.contentAPI.sanitize.input(input, strapi.contentType(uid), withRoute(options));
    },
  },
};
