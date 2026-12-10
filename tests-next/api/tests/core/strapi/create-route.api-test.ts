// Routes created with `factories.createRoute`, in an API module of the app. Extra params are added
// at registration by a server script (server/create-route.js), which also reads the registered
// routes.
import path from 'node:path';
import fs from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type Client, type TestApp } from '../../helpers';

/**
 * - `refunds`, `private-refunds`, `guarded-refunds` and `discounts` have a function handler that
 *   reads `ctx.input`;
 * - `pay` references a core controller action, which parses with `await payRoute.parseInput(ctx)`
 *   and then calls `this.sanitizeInput`. The route keeps its string handler, so Strapi generates its
 *   scope.
 * - `ship` references a controller action that never calls `parseInput`: the route chain still
 *   parses the request, after its policy.
 *
 * The app adds a required query param and an input param to these routes at registration, as a
 * plugin can.
 */
const API_NAME = 'validated-order';
const UID = `api::${API_NAME}.${API_NAME}`;
const PAY_ACTION = `${UID}.pay`;
const STATUS_ACTION = `${UID}.status`;
const SHIP_ACTION = `${UID}.ship`;
const POLICY = `api::${API_NAME}.is-allowed`;

const files = {
  [`content-types/${API_NAME}/schema.json`]: JSON.stringify({
    kind: 'collectionType',
    collectionName: 'validated_orders',
    info: {
      singularName: API_NAME,
      pluralName: 'validated-orders',
      displayName: 'Validated order',
    },
    options: { draftAndPublish: false },
    attributes: { title: { type: 'string' }, amount: { type: 'integer' } },
  }),
  [`routes/${API_NAME}.js`]: `
    const { factories } = require('@strapi/strapi');
    const { z } = require('@strapi/utils');

    const echo = (ctx) => ({
      input: ctx.input,
      raw: { params: ctx.params, query: ctx.query, body: ctx.request.body },
    });

    const refundRequest = {
      params: { id: z.coerce.number().int() },
      query: { notify: z.stringbool().optional() },
      body: { 'application/json': z.object({ amount: z.number().positive() }) },
    };

    const refundRoute = factories.createRoute({
      method: 'POST',
      path: '/validated-orders/:id/refunds',
      request: refundRequest,
      config: { auth: false },
      handler: echo,
    });

    const privateRefundRoute = factories.createRoute({
      method: 'POST',
      path: '/validated-orders/:id/private-refunds',
      request: refundRequest,
      handler: echo,
    });

    // A policy runs before the parse: a request without \`x-allow\` gets a 403, whatever its body.
    const guardedRefundRoute = factories.createRoute({
      method: 'POST',
      path: '/validated-orders/:id/guarded-refunds',
      request: refundRequest,
      config: { auth: false, policies: ['${POLICY}'] },
      handler: echo,
    });

    const discountRoute = factories.createRoute({
      method: 'POST',
      path: '/validated-orders/:id/discounts',
      request: {
        params: { id: z.coerce.number().int() },
        body: {
          'application/json': z
            .object({ min: z.number(), max: z.number() })
            .refine(({ min, max }) => min <= max, { message: 'min must not exceed max', path: ['min'] }),
        },
      },
      config: { auth: false },
      handler: echo,
    });

    // \`looseObject\` keeps the keys it does not declare, so \`sanitizeInput\` has an \`id\` to remove.
    const payRoute = factories.createRoute({
      method: 'POST',
      path: '/validated-orders/:id/pay',
      handler: '${PAY_ACTION}',
      request: {
        params: { id: z.coerce.number().int() },
        query: { notify: z.stringbool().optional() },
        body: {
          'application/json': z.object({
            data: z.looseObject({ title: z.string(), amount: z.number().int() }),
          }),
        },
      },
    });

    // Routes that declare no body. The app registers an input param without \`matchRoute\`, which
    // merges a JSON body schema into them.
    const showRoute = factories.createRoute({
      method: 'GET',
      path: '/validated-orders/:id',
      request: { params: { id: z.coerce.number().int() } },
      config: { auth: false },
      handler: echo,
    });

    const statusRoute = factories.createRoute({
      method: 'GET',
      path: '/validated-orders/:id/status',
      handler: '${STATUS_ACTION}',
      request: { params: { id: z.coerce.number().int() } },
      config: { auth: false },
    });

    const cancelRoute = factories.createRoute({
      method: 'POST',
      path: '/validated-orders/:id/cancel',
      request: { params: { id: z.coerce.number().int() } },
      config: { auth: false },
      handler: echo,
    });

    // The action never calls \`parseInput\`. A policy runs before the parse.
    const shipRoute = factories.createRoute({
      method: 'POST',
      path: '/validated-orders/:id/ship',
      handler: '${SHIP_ACTION}',
      request: {
        params: { id: z.coerce.number().int() },
        body: { 'application/json': z.object({ carrier: z.string() }) },
      },
      config: { auth: false, policies: ['${POLICY}'] },
    });

    module.exports = {
      payRoute,
      statusRoute,
      routes: [
        refundRoute,
        privateRefundRoute,
        guardedRefundRoute,
        discountRoute,
        payRoute,
        showRoute,
        statusRoute,
        cancelRoute,
        shipRoute,
      ],
    };
  `,
  [`policies/is-allowed.js`]: `
    module.exports = (policyContext) => policyContext.request.get('x-allow') === 'yes';
  `,
  [`controllers/${API_NAME}.js`]: `
    const { factories } = require('@strapi/strapi');
    const { payRoute, statusRoute } = require('../routes/${API_NAME}');

    module.exports = factories.createCoreController('${UID}', () => ({
      async pay(ctx) {
        const input = await payRoute.parseInput(ctx);
        const sanitized = await this.sanitizeInput(input.body.data, ctx);

        return { input, sanitized };
      },
      async status(ctx) {
        return { input: await statusRoute.parseInput(ctx) };
      },
      async ship(ctx) {
        return { raw: { params: ctx.params, body: ctx.request.body } };
      },
    }));
  `,
};

interface RouteInfo {
  keys: string[];
  scope: string[] | null;
  hasBody: boolean;
  jsonBodyKeys: string[] | null;
}

let ctx: TestApp;
let api: Client;

const pathsOf = (res: { body: any }) =>
  res.body.error.details.errors.map(({ path: issuePath }: { path: string[] }) =>
    issuePath.join('.')
  );

const routeInfo = (routePath: string) =>
  runInServer<RouteInfo>(ctx.server, 'create-route', 'route', { path: routePath });

// `request()` sends JSON bodies only.
const postForm = async (routePath: string, fields: Record<string, string>) => {
  const res = await fetch(`${ctx.server.url}/api${routePath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });

  return { status: res.status, body: await res.json() };
};

const multipart = (fields: Record<string, string>) => {
  const formData = new FormData();

  for (const [name, value] of Object.entries(fields)) {
    formData.append(name, value);
  }

  return formData;
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'create-route',
    async scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/create-route.js'));

      const apiDir = path.join(app.dir, 'src/api', API_NAME);

      for (const [file, contents] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(apiDir, file)), { recursive: true });
        await fs.writeFile(path.join(apiDir, file), contents);
      }
    },
  });

  api = createContentAPIClient(ctx.server);
});

afterAll(stopAllServers);

describe('with a function handler', () => {
  test('hands coerced values to the handler and keeps the raw values', async () => {
    const res = await api.post('/validated-orders/7/refunds?notify=false&extra=1', {
      body: { amount: 5, note: 'late' },
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      input: { params: { id: 7 }, query: { notify: false }, body: { amount: 5 } },
      raw: {
        params: { id: '7' },
        query: { notify: 'false', extra: '1' },
        body: { amount: 5, note: 'late' },
      },
    });
  });

  test('answers one 400 that lists every params, query and body issue', async () => {
    const res = await api.post('/validated-orders/abc/refunds?notify=maybe', {
      body: { amount: '5' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.name).toBe('ValidationError');
    expect(pathsOf(res)).toEqual(['params.id', 'query.notify', 'body.amount']);
  });

  test('answers 415 for a body sent with an undeclared media type', async () => {
    const res = await postForm('/validated-orders/7/refunds', { amount: '5' });

    expect(res.status).toBe(415);
    expect(res.body.error.name).toBe('UnsupportedMediaTypeError');
  });

  test('leaves out the params added at registration, and does not require them', async () => {
    const res = await api.post('/validated-orders/7/refunds?search=shoes', {
      body: { amount: 5, clientMutationId: 'abc' },
    });

    expect(res.status).toBe(200);
    expect(res.body.input).toEqual({ params: { id: 7 }, query: {}, body: { amount: 5 } });
    expect(res.body.raw.query).toEqual({ search: 'shoes' });
  });

  test('keeps the refinement of a body that addInputParams merged a param into', async () => {
    const route = await routeInfo('/validated-orders/:id/discounts');
    expect(route.jsonBodyKeys).toContain('clientMutationId');

    const res = await api.post('/validated-orders/7/discounts', { body: { min: 5, max: 1 } });

    expect(res.status).toBe(400);
    expect(pathsOf(res)).toEqual(['body.min']);
  });

  test('answers 400 at body to a POST without a body', async () => {
    const res = await api.post('/validated-orders/7/refunds');

    expect(res.status).toBe(400);
    expect(pathsOf(res)).toEqual(['body']);
  });

  test('authenticates before it parses', async () => {
    const res = await api.post('/validated-orders/abc/private-refunds', { body: { amount: '5' } });

    expect(res.status).toBe(401);
  });

  test('runs the policies before it parses', async () => {
    const denied = await api.post('/validated-orders/abc/guarded-refunds', {
      body: { amount: 'five' },
    });

    expect(denied.status).toBe(403);

    const allowed = await api.post('/validated-orders/abc/guarded-refunds', {
      body: { amount: 'five' },
      headers: { 'x-allow': 'yes' },
    });

    expect(allowed.status).toBe(400);
  });
});

describe('with a route that declares no body', () => {
  test('a GET request passes, although addInputParams merged a body schema', async () => {
    expect((await routeInfo('/validated-orders/:id')).hasBody).toBe(true);

    const res = await api.get('/validated-orders/7');

    expect(res.status).toBe(200);
    expect(res.body.input).toEqual({ params: { id: 7 } });
  });

  test('a JSON, multipart or form request passes, and its body is not in ctx.input', async () => {
    const json = await api.post('/validated-orders/7/cancel', { body: { reason: 'late' } });

    expect(json.status).toBe(200);
    expect(json.body.input).toEqual({ params: { id: 7 } });
    expect(json.body.raw.body).toEqual({ reason: 'late' });

    const formData = await api.post('/validated-orders/7/cancel', {
      formData: multipart({ reason: 'late' }),
    });

    expect(formData.status).toBe(200);
    expect(formData.body.input).toEqual({ params: { id: 7 } });

    const form = await postForm('/validated-orders/7/cancel', { reason: 'late' });

    expect(form.status).toBe(200);
    expect(form.body.input).toEqual({ params: { id: 7 } });
  });

  test('a GET request to a controller action passes', async () => {
    const res = await api.get('/validated-orders/7/status');

    expect(res.status).toBe(200);
    expect(res.body.input).toEqual({ params: { id: 7 } });
  });
});

describe('with a controller action', () => {
  test('generates the permission scope from the action name', async () => {
    const route = await routeInfo('/validated-orders/:id/pay');

    expect(route.scope).toEqual([PAY_ACTION]);
    expect(route.keys).not.toContain('parseInput');
  });

  test('authorizes before it parses', async () => {
    const res = await api.post('/validated-orders/abc/pay?notify=maybe', {
      body: { data: { title: 5, amount: 'x' } },
    });

    expect(res.status).toBe(403);
  });

  describe('once the public role may call the action', () => {
    beforeAll(async () => {
      const role = await queryDb<{ id: number }>(
        ctx.server,
        'plugin::users-permissions.role',
        'findOne',
        { where: { type: 'public' } }
      );

      await queryDb(ctx.server, 'plugin::users-permissions.permission', 'create', {
        data: { action: PAY_ACTION, role: role.id },
      });
    });

    test('hands coerced values to the action, which sanitizes them', async () => {
      const res = await api.post('/validated-orders/7/pay?notify=true&extra=1', {
        body: { data: { title: 't', amount: 5, id: 99 } },
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        // Validated, not sanitized: the parsed body still has the `id` that sanitizeInput removes.
        input: {
          params: { id: 7 },
          query: { notify: true },
          body: { data: { title: 't', amount: 5, id: 99 } },
        },
        sanitized: { title: 't', amount: 5 },
      });
    });

    test('answers one 400 that lists every params, query and body issue', async () => {
      const res = await api.post('/validated-orders/abc/pay?notify=maybe', {
        body: { data: { title: 5, amount: 'x' } },
      });

      expect(res.status).toBe(400);
      expect(pathsOf(res)).toEqual([
        'params.id',
        'query.notify',
        'body.data.title',
        'body.data.amount',
      ]);
    });

    test('answers 415 for a body sent with an undeclared media type', async () => {
      const res = await postForm('/validated-orders/7/pay', { title: 't' });

      expect(res.status).toBe(415);
    });

    test('leaves out a param added with addQueryParams', async () => {
      const res = await api.post('/validated-orders/7/pay?search=shoes', {
        body: { data: { title: 't', amount: 5 } },
      });

      expect(res.status).toBe(200);
      expect(res.body.input.query).toEqual({});
    });
  });
});

describe('with a controller action that never calls parseInput', () => {
  test('answers 403 to a request the policy denies, whatever its values', async () => {
    const res = await api.post('/validated-orders/abc/ship', { body: { carrier: 5 } });

    expect(res.status).toBe(403);
  });

  test('answers 400 after the policy, before the action runs', async () => {
    const res = await api.post('/validated-orders/abc/ship', {
      body: { carrier: 5 },
      headers: { 'x-allow': 'yes' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.name).toBe('ValidationError');
    expect(pathsOf(res)).toEqual(['params.id', 'body.carrier']);
  });

  test('runs the action with the raw values of a valid request', async () => {
    const res = await api.post('/validated-orders/7/ship', {
      body: { carrier: 'ups' },
      headers: { 'x-allow': 'yes' },
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ raw: { params: { id: '7' }, body: { carrier: 'ups' } } });
  });
});
