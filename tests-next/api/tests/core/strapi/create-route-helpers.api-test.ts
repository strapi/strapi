// The content API helpers (`this.sanitizeInput`, `this.validateInput`, `this.sanitizeQuery`,
// `this.validateQuery`, `strapi.contentAPI.sanitize` and `validate`) on a route created with
// `factories.createRoute`, after the action read the parsed request, and on routes whose action
// hands them raw values.
import path from 'node:path';
import fs from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type Client, type TestApp } from '../../helpers';

/**
 * - `parsed` is created with `createRoute`, and its action reads the parsed request with
 *   `parseInput`;
 * - `unparsed` is created with `createRoute`, and its action never calls `parseInput`: the route
 *   chain parses the request, and the action hands the helpers the raw values;
 * - `plain` declares the same `request` without `createRoute`: nothing parses the request.
 *
 * `amount` and `urgent` (body) and `dryRun` (query) do not accept their own output. The app adds
 * the query param `search` and the input param `clientMutationId` at registration.
 */
const API_NAME = 'probe-order';
const UID = `api::${API_NAME}.${API_NAME}`;

const files = {
  [`content-types/${API_NAME}/schema.json`]: JSON.stringify({
    kind: 'collectionType',
    collectionName: 'probe_orders',
    info: { singularName: API_NAME, pluralName: 'probe-orders', displayName: 'Probe order' },
    options: { draftAndPublish: false },
    attributes: {
      title: { type: 'string' },
      amount: { type: 'integer' },
      urgent: { type: 'boolean' },
    },
  }),
  [`routes/${API_NAME}.js`]: `
    const { factories } = require('@strapi/strapi');
    const { z } = require('@strapi/utils');

    const request = () => ({
      query: {
        dryRun: z.stringbool().optional(),
        ids: z.array(z.coerce.number().int()).optional(),
      },
      body: {
        'application/json': z.object({
          title: z.string(),
          amount: z.string().regex(/^\\d+$/).pipe(z.coerce.number().int()),
          urgent: z.stringbool().optional(),
        }),
      },
    });

    const parsedRoute = factories.createRoute({
      method: 'POST',
      path: '/probe-orders/parsed',
      handler: '${UID}.parsed',
      request: request(),
      config: { auth: false },
    });

    const unparsedRoute = factories.createRoute({
      method: 'POST',
      path: '/probe-orders/unparsed',
      handler: '${UID}.raw',
      request: request(),
      config: { auth: false },
    });

    const plainRoute = {
      method: 'POST',
      path: '/probe-orders/plain',
      handler: '${UID}.raw',
      request: request(),
      config: { auth: false },
    };

    module.exports = { parsedRoute, routes: [parsedRoute, unparsedRoute, plainRoute] };
  `,
  [`controllers/${API_NAME}.js`]: `
    const { factories } = require('@strapi/strapi');
    const { parsedRoute } = require('../routes/${API_NAME}');

    const attempt = async (run) => {
      try {
        const value = await run();

        return { value: value === undefined ? 'no error' : value };
      } catch (error) {
        return { error: { name: error.name, message: error.message, details: error.details } };
      }
    };

    module.exports = factories.createCoreController('${UID}', ({ strapi }) => ({
      // Hands the helpers the values the route parsed.
      async parsed(ctx) {
        const input = await parsedRoute.parseInput(ctx);
        const contentType = strapi.contentType('${UID}');
        const options = { auth: ctx.state.auth, route: ctx.state.route };
        const { clientMutationId } = ctx.request.body;

        return {
          input,
          sanitizeInput: await attempt(() => this.sanitizeInput(input.body, ctx)),
          validateInput: await attempt(() => this.validateInput(input.body, ctx)),
          sanitizeInputWithRegisteredParam: await attempt(() =>
            this.sanitizeInput({ ...input.body, clientMutationId }, ctx)
          ),
          validateInputWithRegisteredParam: await attempt(() =>
            this.validateInput({ ...input.body, clientMutationId }, ctx)
          ),
          sanitizeParsedQuery: await attempt(() =>
            strapi.contentAPI.sanitize.query(input.query, contentType, options)
          ),
          validateParsedQuery: await attempt(() =>
            strapi.contentAPI.validate.query(input.query, contentType, {
              ...options,
              strictParams: true,
            })
          ),
          sanitizeQuery: await attempt(() => this.sanitizeQuery(ctx)),
          validateQuery: await attempt(() => this.validateQuery(ctx)),
        };
      },

      // Hands the helpers the raw values.
      async raw(ctx) {
        return {
          sanitizeInput: await attempt(() => this.sanitizeInput(ctx.request.body, ctx)),
          validateInput: await attempt(() => this.validateInput(ctx.request.body, ctx)),
          sanitizeQuery: await attempt(() => this.sanitizeQuery(ctx)),
          validateQuery: await attempt(() => this.validateQuery(ctx)),
        };
      },
    }));
  `,
};

let ctx: TestApp;
let api: Client;

// `name` labels the call in the test source only.
const post = async (_name: string, url: string, body: Record<string, unknown>) =>
  api.post(url, { body });

const setStrictParams = (value: boolean | undefined) =>
  runInServer(ctx.server, 'create-route-helpers', 'setStrictParams', { value });

beforeAll(async () => {
  ctx = await setupApp({
    name: 'create-route-helpers',
    async scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/create-route-helpers.js'));

      const apiDir = path.join(app.dir, 'src/api', API_NAME);

      for (const [file, contents] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(apiDir, file)), { recursive: true });
        await fs.writeFile(path.join(apiDir, file), contents);
      }
    },
  });

  api = createContentAPIClient(ctx.server);
});

afterAll(async () => {
  await stopAllServers();
});

// New apps set `api.rest.strictParams` to true. Without it, validateQuery does not read the keys
// a route declares, and sanitizeInput keeps the keys it does not know.
describe.each([true, false])('with api.rest.strictParams: %s', (strictParams) => {
  const mode = strictParams ? 'strict' : 'lenient';

  beforeAll(async () => {
    await setStrictParams(strictParams);
  });

  describe('after a created route parsed the request', () => {
    test('S5 (b): sanitizeInput and validateInput accept the parsed flat body', async () => {
      const res = await post(`${mode} | parsed: flat body`, '/probe-orders/parsed', {
        title: 't',
        amount: '5',
        urgent: 'true',
      });

      expect(res.status).toBe(200);
      expect(res.body.input.body).toEqual({ title: 't', amount: 5, urgent: true });
      expect(res.body.sanitizeInput).toEqual({ value: { title: 't', amount: 5, urgent: true } });
      expect(res.body.validateInput).toEqual({ value: 'no error' });
    });

    test('S5 (c): sanitizeQuery and validateQuery accept the parsed query', async () => {
      const res = await post(
        `${mode} | parsed: query`,
        '/probe-orders/parsed?dryRun=false&ids[]=1&ids[]=2',
        { title: 't', amount: '5' }
      );

      expect(res.status).toBe(200);
      expect(res.body.input.query).toEqual({ dryRun: false, ids: [1, 2] });
      expect(res.body.sanitizeParsedQuery).toEqual({ value: { dryRun: false, ids: [1, 2] } });
      expect(res.body.validateParsedQuery).toEqual({ value: 'no error' });
      // The raw query keeps the declared keys as the request sent them.
      expect(res.body.sanitizeQuery).toEqual({ value: { dryRun: 'false', ids: ['1', '2'] } });
      expect(res.body.validateQuery).toEqual({ value: 'no error' });
    });

    test('the helpers still check the params added at registration', async () => {
      const res = await post(
        `${mode} | parsed: registered params`,
        '/probe-orders/parsed?search=too-long-a-value&dryRun=true',
        { title: 't', amount: '5', clientMutationId: 'too long' }
      );

      expect(res.status).toBe(200);
      // `search` and `clientMutationId` fail their schema: the sanitizers remove them.
      expect(res.body.sanitizeQuery).toEqual({ value: { dryRun: 'true' } });
      expect(res.body.sanitizeInputWithRegisteredParam).toEqual({
        value: { title: 't', amount: 5 },
      });
      expect(res.body.validateInputWithRegisteredParam.error).toMatchObject({
        name: 'ValidationError',
        details: { key: 'clientMutationId', source: 'body' },
      });

      if (strictParams) {
        expect(res.body.validateQuery.error).toMatchObject({
          name: 'ValidationError',
          details: { key: 'search', source: 'query' },
        });
      } else {
        expect(res.body.validateQuery).toEqual({ value: 'no error' });
      }
    });

    test('an invalid declared value answers 400 before any helper runs', async () => {
      const res = await post(
        `${mode} | parsed: invalid declared values`,
        '/probe-orders/parsed?dryRun=maybe',
        { title: 't', amount: 'five' }
      );

      expect(res.status).toBe(400);
      expect(res.body.error.name).toBe('ValidationError');
    });
  });

  /**
   * The action hands the raw values: a created route whose action never calls `parseInput`, and a
   * route that declares the same request without `createRoute`. The helpers check the declared
   * keys, as on develop.
   */
  describe.each(['unparsed', 'plain'])('on the %s route, with raw values', (name) => {
    test('the helpers coerce valid declared values', async () => {
      const res = await post(
        `${mode} | ${name}: valid`,
        `/probe-orders/${name}?dryRun=false&ids[]=1`,
        { title: 't', amount: '5', urgent: 'true' }
      );

      expect(res.status).toBe(200);
      expect(res.body.sanitizeInput).toEqual({ value: { title: 't', amount: 5, urgent: true } });
      expect(res.body.validateInput).toEqual({ value: 'no error' });
      expect(res.body.sanitizeQuery).toEqual({ value: { dryRun: false, ids: [1] } });
      expect(res.body.validateQuery).toEqual({ value: 'no error' });
    });
  });

  test('the unparsed route answers 400 to invalid declared values before the action runs', async () => {
    const res = await post(`${mode} | unparsed: invalid`, '/probe-orders/unparsed?dryRun=maybe', {
      title: 't',
      amount: 'five',
    });

    expect(res.status).toBe(400);
    expect(res.body.error.name).toBe('ValidationError');
  });

  test('on the plain route, the helpers remove or reject invalid declared values', async () => {
    const res = await post(`${mode} | plain: invalid`, '/probe-orders/plain?dryRun=maybe', {
      title: 't',
      amount: 'five',
    });

    expect(res.status).toBe(200);
    expect(res.body.sanitizeInput).toEqual({ value: { title: 't' } });
    expect(res.body.validateInput.error).toMatchObject({ details: { key: 'amount' } });
    expect(res.body.sanitizeQuery).toEqual({ value: {} });

    if (strictParams) {
      expect(res.body.validateQuery.error).toMatchObject({
        name: 'ValidationError',
        details: { key: 'dryRun', source: 'query' },
      });
    } else {
      expect(res.body.validateQuery).toEqual({ value: 'no error' });
    }
  });
});
