import path from 'path';
import fs from 'node:fs/promises';
import request from 'supertest';

import { createStrapiInstance } from 'api-tests/strapi';

/**
 * Routes defined with `factories.defineRoute`, in an API module of the test app:
 * - `refunds`, `private-refunds` and `discounts` have a function handler that reads `ctx.input`;
 * - `pay` references a core controller action, which parses with `await payRoute.parseInput(ctx)`
 *   and then calls `this.sanitizeInput`. The route keeps its string handler, so Strapi generates its
 *   scope.
 *
 * The app adds a required query param and an input param to these routes at registration, as a
 * plugin can. The module files are written before the app boots and removed after.
 */
const API_NAME = 'validated-order';
const UID = `api::${API_NAME}.${API_NAME}`;
const PAY_ACTION = `${UID}.pay`;
const STATUS_ACTION = `${UID}.status`;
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

    const refundRoute = factories.defineRoute({
      method: 'POST',
      path: '/validated-orders/:id/refunds',
      request: refundRequest,
      config: { auth: false },
      handler: echo,
    });

    const privateRefundRoute = factories.defineRoute({
      method: 'POST',
      path: '/validated-orders/:id/private-refunds',
      request: refundRequest,
      handler: echo,
    });

    // A policy runs before the parse: a request without \`x-allow\` gets a 403, whatever its body.
    const guardedRefundRoute = factories.defineRoute({
      method: 'POST',
      path: '/validated-orders/:id/guarded-refunds',
      request: refundRequest,
      config: { auth: false, policies: ['${POLICY}'] },
      handler: echo,
    });

    const discountRoute = factories.defineRoute({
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
    const payRoute = factories.defineRoute({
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
    const showRoute = factories.defineRoute({
      method: 'GET',
      path: '/validated-orders/:id',
      request: { params: { id: z.coerce.number().int() } },
      config: { auth: false },
      handler: echo,
    });

    const statusRoute = factories.defineRoute({
      method: 'GET',
      path: '/validated-orders/:id/status',
      handler: '${STATUS_ACTION}',
      request: { params: { id: z.coerce.number().int() } },
      config: { auth: false },
    });

    const cancelRoute = factories.defineRoute({
      method: 'POST',
      path: '/validated-orders/:id/cancel',
      request: { params: { id: z.coerce.number().int() } },
      config: { auth: false },
      handler: echo,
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
    }));
  `,
};

const pathsOf = (res: request.Response) =>
  res.body.error.details.errors.map(({ path: issuePath }: { path: string[] }) =>
    issuePath.join('.')
  );

describe('Routes defined with factories.defineRoute', () => {
  let strapi;
  let apiDir: string;
  let agent: ReturnType<typeof request>;

  const grantPublicPay = async () => {
    const role = await strapi.db
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: 'public' } });

    await strapi.db
      .query('plugin::users-permissions.permission')
      .create({ data: { action: PAY_ACTION, role: role.id } });
  };

  beforeAll(async () => {
    apiDir = path.join(path.dirname(process.env.ENV_PATH as string), 'src/api', API_NAME);

    for (const [file, contents] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(apiDir, file)), { recursive: true });
      await fs.writeFile(path.join(apiDir, file), contents);
    }

    strapi = await createStrapiInstance({
      bypassAuth: false,
      register({ strapi: s }) {
        s.contentAPI.addQueryParams({
          search: {
            schema: (z) => z.string().max(10).optional(),
            matchRoute: (route) => route.path.startsWith('/validated-orders'),
          },
          // Required: a defined route does not parse it, so requests without it pass.
          channel: {
            schema: (z) => z.string(),
            matchRoute: (route) => route.path.startsWith('/validated-orders'),
          },
        });
        // No `matchRoute`: merged into the body schema of every content API route, GET included.
        s.contentAPI.addInputParams({
          clientMutationId: { schema: (z) => z.string().max(100).optional() },
        });
      },
    });

    agent = request(strapi.server.httpServer);
  });

  afterAll(async () => {
    await strapi.db
      .query('plugin::users-permissions.permission')
      .deleteMany({ where: { action: PAY_ACTION } });
    await strapi.destroy();
    await fs.rm(apiDir, { recursive: true, force: true });
  });

  describe('with a function handler', () => {
    test('hands coerced values to the handler and keeps the raw values', async () => {
      const res = await agent
        .post('/api/validated-orders/7/refunds?notify=false&extra=1')
        .send({ amount: 5, note: 'late' });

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
      const res = await agent
        .post('/api/validated-orders/abc/refunds?notify=maybe')
        .send({ amount: '5' });

      expect(res.status).toBe(400);
      expect(res.body.error.name).toBe('ValidationError');
      expect(pathsOf(res)).toEqual(['params.id', 'query.notify', 'body.amount']);
    });

    test('answers 415 for a body sent with an undeclared media type', async () => {
      const res = await agent
        .post('/api/validated-orders/7/refunds')
        .type('form')
        .send({ amount: '5' });

      expect(res.status).toBe(415);
      expect(res.body.error.name).toBe('UnsupportedMediaTypeError');
    });

    test('leaves out the params added at registration, and does not require them', async () => {
      const res = await agent
        .post('/api/validated-orders/7/refunds?search=shoes')
        .send({ amount: 5, clientMutationId: 'abc' });

      expect(res.status).toBe(200);
      expect(res.body.input).toEqual({ params: { id: 7 }, query: {}, body: { amount: 5 } });
      expect(res.body.raw.query).toEqual({ search: 'shoes' });
    });

    test('keeps the refinement of a body that addInputParams merged a param into', async () => {
      const route = strapi.apis[API_NAME].routes[API_NAME].routes.find(
        ({ path: routePath }) => routePath === '/validated-orders/:id/discounts'
      );
      expect(Object.keys(route.request.body['application/json'].shape)).toContain(
        'clientMutationId'
      );

      const res = await agent.post('/api/validated-orders/7/discounts').send({ min: 5, max: 1 });

      expect(res.status).toBe(400);
      expect(pathsOf(res)).toEqual(['body.min']);
    });

    test('answers 400 at body to a POST without a body', async () => {
      const res = await agent.post('/api/validated-orders/7/refunds');

      expect(res.status).toBe(400);
      expect(pathsOf(res)).toEqual(['body']);
    });

    test('authenticates before it parses', async () => {
      const res = await agent
        .post('/api/validated-orders/abc/private-refunds')
        .send({ amount: '5' });

      expect(res.status).toBe(401);
    });

    test('runs the policies before it parses', async () => {
      const denied = await agent
        .post('/api/validated-orders/abc/guarded-refunds')
        .send({ amount: 'five' });

      expect(denied.status).toBe(403);

      const allowed = await agent
        .post('/api/validated-orders/abc/guarded-refunds')
        .set('x-allow', 'yes')
        .send({ amount: 'five' });

      expect(allowed.status).toBe(400);
    });
  });

  describe('with a route that declares no body', () => {
    test('a GET request passes, although addInputParams merged a body schema', async () => {
      const route = strapi.apis[API_NAME].routes[API_NAME].routes.find(
        ({ path: routePath }) => routePath === '/validated-orders/:id'
      );
      expect(route.request.body).toBeDefined();

      const res = await agent.get('/api/validated-orders/7');

      expect(res.status).toBe(200);
      expect(res.body.input).toEqual({ params: { id: 7 } });
    });

    test('a JSON, multipart or form request passes, and its body is not in ctx.input', async () => {
      const json = await agent.post('/api/validated-orders/7/cancel').send({ reason: 'late' });

      expect(json.status).toBe(200);
      expect(json.body.input).toEqual({ params: { id: 7 } });
      expect(json.body.raw.body).toEqual({ reason: 'late' });

      const multipart = await agent.post('/api/validated-orders/7/cancel').field('reason', 'late');

      expect(multipart.status).toBe(200);
      expect(multipart.body.input).toEqual({ params: { id: 7 } });

      const form = await agent
        .post('/api/validated-orders/7/cancel')
        .type('form')
        .send({ reason: 'late' });

      expect(form.status).toBe(200);
      expect(form.body.input).toEqual({ params: { id: 7 } });
    });

    test('a GET request to a controller action passes', async () => {
      const res = await agent.get('/api/validated-orders/7/status');

      expect(res.status).toBe(200);
      expect(res.body.input).toEqual({ params: { id: 7 } });
    });
  });

  describe('with a controller action', () => {
    test('generates the permission scope from the action name', () => {
      const route = strapi.apis[API_NAME].routes[API_NAME].routes.find(
        ({ path: routePath }) => routePath === '/validated-orders/:id/pay'
      );

      expect(route.config.auth.scope).toEqual([PAY_ACTION]);
      expect(Object.keys(route)).not.toContain('parseInput');
    });

    test('authorizes before it parses', async () => {
      const res = await agent
        .post('/api/validated-orders/abc/pay?notify=maybe')
        .send({ data: { title: 5, amount: 'x' } });

      expect(res.status).toBe(403);
    });

    describe('once the public role may call the action', () => {
      beforeAll(grantPublicPay);

      test('hands coerced values to the action, which sanitizes them', async () => {
        const res = await agent
          .post('/api/validated-orders/7/pay?notify=true&extra=1')
          .send({ data: { title: 't', amount: 5, id: 99 } });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({
          // Validated, not sanitized: the parsed body still has the \`id\` that sanitizeInput removes.
          input: {
            params: { id: 7 },
            query: { notify: true },
            body: { data: { title: 't', amount: 5, id: 99 } },
          },
          sanitized: { title: 't', amount: 5 },
        });
      });

      test('answers one 400 that lists every params, query and body issue', async () => {
        const res = await agent
          .post('/api/validated-orders/abc/pay?notify=maybe')
          .send({ data: { title: 5, amount: 'x' } });

        expect(res.status).toBe(400);
        expect(pathsOf(res)).toEqual([
          'params.id',
          'query.notify',
          'body.data.title',
          'body.data.amount',
        ]);
      });

      test('answers 415 for a body sent with an undeclared media type', async () => {
        const res = await agent
          .post('/api/validated-orders/7/pay')
          .type('form')
          .send({ title: 't' });

        expect(res.status).toBe(415);
      });

      test('leaves out a param added with addQueryParams', async () => {
        const res = await agent
          .post('/api/validated-orders/7/pay?search=shoes')
          .send({ data: { title: 't', amount: 5 } });

        expect(res.status).toBe(200);
        expect(res.body.input.query).toEqual({});
      });
    });
  });
});
