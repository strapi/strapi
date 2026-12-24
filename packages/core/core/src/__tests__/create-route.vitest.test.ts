import http from 'http';
import os from 'os';
import Router from '@koa/router';
import { generate } from '@strapi/openapi';
import type { Core } from '@strapi/types';
import { sanitizeRouteForSerialization, z, type RouteLike } from '@strapi/utils';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { createRoute } from '../factories';
import { body } from '../middlewares/body';
import { errors } from '../middlewares/errors';
import { query } from '../middlewares/query';
import createContentAPI from '../services/content-api';
import { createServer } from '../services/server';
import composeEndpoint from '../services/server/compose-endpoint';
import createKoaApp from '../services/server/koa';

/**
 * Sends real HTTP requests through the middlewares a Strapi app runs for a route: the errors, query
 * (qs) and body (koa-body) middlewares, then the route chain built by `compose-endpoint`. Only the
 * auth and policies services are replaced: a request is authenticated when it sends
 * `Authorization: Bearer ok`, and a route's policies are the functions in its `config.policies`.
 */
const createApp = (routes: Core.RouteInput[], controllers: Record<string, unknown> = {}) => {
  const app = createKoaApp({});
  const strapi = {
    server: { app },
    controller: (uid: string) => controllers[uid],
    config: { get: (_key: string, defaultValue?: unknown) => defaultValue },
    plugin: () => undefined,
    get(name: string) {
      if (name === 'policies') {
        return {
          resolve: (policies: unknown[]) => policies.map((handler) => ({ handler, config: {} })),
        };
      }

      if (name === 'auth') {
        return {
          authenticate: (ctx: any, next: () => Promise<unknown>) =>
            ctx.get('authorization') === 'Bearer ok' ? next() : ctx.unauthorized(),
          verify: async () => undefined,
        };
      }

      return undefined;
    },
  } as unknown as Core.Strapi;

  const router = new Router();

  app.use(errors({}, { strapi }) as Core.MiddlewareHandler);
  query({}, { strapi });
  app.use(body({}, { strapi }) as Core.MiddlewareHandler);

  for (const route of routes) {
    composeEndpoint(strapi)({ ...route, info: {} } as Core.Route, { router });
  }

  app.use(router.routes());

  return app.callback();
};

const echo = (ctx: any) => ({
  input: ctx.input,
  raw: { params: ctx.params, query: ctx.query, body: ctx.request.body },
});

// A route whose handler is a controller action: the action parses with the route's `parseInput`.
const payRoute = createRoute({
  method: 'POST',
  path: '/orders/:id/pay',
  handler: 'api::order.order.pay',
  request: {
    params: { id: z.coerce.number().int() },
    body: { 'application/json': z.object({ amount: z.number() }) },
  },
});

// Routes that declare no body, before `addInputParams` merges a JSON body schema into them.
const showRoute = createRoute({
  method: 'GET',
  path: '/orders/:id',
  request: { params: { id: z.coerce.number().int() } },
  handler: echo,
});

const statusRoute = createRoute({
  method: 'GET',
  path: '/orders/:id/status',
  handler: 'api::order.order.status',
  request: { params: { id: z.coerce.number().int() } },
});

const cancelRoute = createRoute({
  method: 'POST',
  path: '/orders/:id/cancel',
  request: { params: { id: z.coerce.number().int() } },
  handler: echo,
});

// As registration does for an app that calls `addInputParams` without `matchRoute`.
const contentAPI = createContentAPI({} as Core.Strapi);
contentAPI.addInputParams({ clientMutationId: { schema: z.string().max(100).optional() } });
contentAPI.applyExtraParamsToRoutes([showRoute, statusRoute, cancelRoute] as Core.Route[]);

// A route whose controller action never calls `parseInput`. Its policy allows requests that send
// `x-allow: yes`.
const shipRoute = createRoute({
  method: 'POST',
  path: '/orders/:id/ship',
  handler: 'api::order.order.ship',
  request: {
    params: { id: z.coerce.number().int() },
    body: { 'application/json': z.object({ carrier: z.string() }) },
  },
  config: {
    policies: [(policyContext: any) => policyContext.request.get('x-allow') === 'yes'],
  },
});

const ship = vi.fn((ctx: any) => ({
  raw: { params: ctx.params, body: ctx.request.body },
}));

// Runs once per parse of a request to the counted routes.
const countParse = vi.fn(async () => true);
const countedRequest = { params: { id: z.coerce.number().int().refine(countParse) } };

const countedActionRoute = createRoute({
  method: 'GET',
  path: '/counted/:id',
  handler: 'api::order.order.counted',
  request: countedRequest,
});

const countedFunctionRoute = createRoute({
  method: 'GET',
  path: '/counted-function/:id',
  request: countedRequest,
  handler: echo,
});

// A route whose policy parses the request with the policy context, which copies the own properties
// of the Koa context but not its `query` getter.
const isPositivePage = async (policyContext: Core.PolicyContext): Promise<boolean> => {
  const { query } = await policyParsedRoute.parseInput(policyContext);

  return query.page > 0;
};

const policyParsedRoute = createRoute({
  method: 'GET',
  path: '/policy-parsed',
  request: { query: { page: z.coerce.number().int().refine(countParse) } },
  config: { policies: [isPositivePage] },
  handler: echo,
});

const orderController = {
  async pay(ctx: any) {
    return { input: await payRoute.parseInput(ctx) };
  },
  async status(ctx: any) {
    return { input: await statusRoute.parseInput(ctx) };
  },
  ship,
  async counted(ctx: any) {
    const input = await countedActionRoute.parseInput(ctx);

    return { input, same: input === (await countedActionRoute.parseInput(ctx)) };
  },
};

// As registration does when it merges the params of `addQueryParams`: it replaces `route.request`.
const searchRoute = createRoute({
  method: 'GET',
  path: '/search',
  request: { query: { page: z.coerce.number() } },
  handler: echo,
});
searchRoute.request = {
  ...searchRoute.request,
  query: { ...searchRoute.request.query, term: z.string() },
} as typeof searchRoute.request;

// Routes that declare a body, a strict, union, array, optional or multipart body among them. As
// registration does for an app that adds required params to every content API route.
const range = z
  .object({ min: z.number(), max: z.number() })
  .refine(({ min, max }) => min <= max, { message: 'min must not exceed max', path: ['min'] });

const mergedRoutes = [
  createRoute({
    method: 'POST',
    path: '/ranges',
    request: { body: { 'application/json': range } },
    handler: echo,
  }),
  createRoute({
    method: 'POST',
    path: '/strict',
    request: { body: { 'application/json': z.strictObject({ amount: z.number() }) } },
    handler: echo,
  }),
  createRoute({
    method: 'POST',
    path: '/payments',
    request: {
      body: {
        'application/json': z.union([
          z.object({ card: z.string() }),
          z.object({ iban: z.string() }),
        ]),
      },
    },
    handler: echo,
  }),
  createRoute({
    method: 'POST',
    path: '/batches',
    request: { body: { 'application/json': z.array(z.object({ id: z.number() })) } },
    handler: echo,
  }),
  createRoute({
    method: 'POST',
    path: '/notes',
    request: { body: { 'application/json': z.object({ text: z.string() }).optional() } },
    handler: echo,
  }),
  createRoute({
    method: 'POST',
    path: '/uploads',
    request: { body: { 'multipart/form-data': z.object({ name: z.string() }) } },
    handler: echo,
  }),
  createRoute({
    method: 'GET',
    path: '/catalog',
    request: { query: { page: z.coerce.number() } },
    handler: echo,
  }),
];

const mergedContentAPI = createContentAPI({} as Core.Strapi);
mergedContentAPI.addQueryParams({ tag: { schema: z.string() } });
mergedContentAPI.addInputParams({ clientMutationId: { schema: z.string() } });
mergedContentAPI.applyExtraParamsToRoutes(mergedRoutes as Core.Route[]);

/**
 * Listens on the loopback address. supertest opens a server per request when it gets a callback, and
 * on macOS a wildcard port can be one that another local process serves, which made tests flaky.
 */
const listen = (callback: http.RequestListener) =>
  new Promise<http.Server>((resolve) => {
    const server = http.createServer(callback);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });

describe('factories.createRoute', () => {
  // One server for the file.
  let app: http.Server;

  beforeAll(async () => {
    app = await listen(
      createApp(
        [
          createRoute({
            method: 'POST',
            path: '/orders/:id/refunds',
            request: {
              params: { id: z.coerce.number().int() },
              query: { notify: z.stringbool().optional() },
              body: { 'application/json': z.object({ amount: z.number().positive() }) },
            },
            handler: echo,
          }),
          createRoute({
            method: 'GET',
            path: '/orders',
            request: {
              query: {
                pagination: z.object({ page: z.coerce.number().int().min(1) }).optional(),
              },
            },
            handler: echo,
          }),
          createRoute({
            method: 'POST',
            path: '/orders/:id/guarded-refunds',
            request: {
              params: { id: z.coerce.number().int() },
              body: { 'application/json': z.object({ amount: z.number().positive() }) },
            },
            config: {
              policies: [(policyContext: any) => policyContext.request.get('x-allow') === 'yes'],
              middlewares: [
                (ctx: any, next: () => Promise<unknown>) => {
                  ctx.request.body = { amount: Number(ctx.request.body.amount) };

                  return next();
                },
              ],
            },
            handler: echo,
          }),
          createRoute({
            method: 'POST',
            path: '/coupons',
            request: {
              body: {
                'application/json': z.object({
                  code: z.string().refine(async (code) => code !== 'taken', 'Code already used'),
                }),
              },
            },
            handler: echo,
          }),
          // The body middleware parses DELETE bodies only when `parsedMethods` lists DELETE.
          createRoute({
            method: 'DELETE',
            path: '/notes/:id',
            request: {
              params: { id: z.coerce.number().int() },
              body: { 'application/json': z.object({ reason: z.string() }) },
            },
            handler: echo,
          }),
          // A route with the same schemas, not created with the helper: nothing is parsed.
          {
            method: 'GET',
            path: '/legacy/:id',
            request: { params: { id: z.coerce.number().int() } },
            handler: echo,
          },
          payRoute,
          shipRoute,
          countedActionRoute,
          countedFunctionRoute,
          policyParsedRoute,
          searchRoute,
          showRoute,
          statusRoute,
          cancelRoute,
          ...mergedRoutes,
        ],
        { 'api::order.order': orderController }
      )
    );
  });

  afterAll(async () => {
    await new Promise((resolve) => {
      app.close(resolve);
    });
  });

  test('hands the parsed request to the handler and keeps the raw values', async () => {
    const res = await request(app)
      .post('/orders/7/refunds?notify=false&extra=1')
      .set('Authorization', 'Bearer ok')
      .send({ amount: 5, note: 'late' })
      .expect(200);

    expect(res.body).toEqual({
      input: { params: { id: 7 }, query: { notify: false }, body: { amount: 5 } },
      raw: {
        params: { id: '7' },
        query: { notify: 'false', extra: '1' },
        body: { amount: 5, note: 'late' },
      },
    });
  });

  test('parses nested qs objects', async () => {
    const res = await request(app)
      .get('/orders?pagination[page]=2')
      .set('Authorization', 'Bearer ok')
      .expect(200);

    expect(res.body.input).toEqual({ query: { pagination: { page: 2 } } });
  });

  test('answers 400 with a ValidationError that lists every issue', async () => {
    const res = await request(app)
      .post('/orders/abc/refunds?notify=maybe')
      .set('Authorization', 'Bearer ok')
      .send({ amount: '5' })
      .expect(400);

    expect(res.body).toMatchObject({
      data: null,
      error: { status: 400, name: 'ValidationError' },
    });
    expect(res.body.error.details.errors.map(({ path }: { path: string[] }) => path)).toEqual([
      ['params', 'id'],
      ['query', 'notify'],
      ['body', 'amount'],
    ]);
  });

  test('answers 415 when the body is not sent with a declared media type', async () => {
    const res = await request(app)
      .post('/orders/7/refunds')
      .set('Authorization', 'Bearer ok')
      .type('form')
      .send({ amount: '5' })
      .expect(415);

    expect(res.body.error).toMatchObject({
      status: 415,
      name: 'UnsupportedMediaTypeError',
      message: 'Request body must be sent as application/json',
    });
  });

  test('parses for a controller action that calls route.parseInput', async () => {
    const res = await request(app)
      .post('/orders/7/pay')
      .set('Authorization', 'Bearer ok')
      .send({ amount: 5 })
      .expect(200);

    expect(res.body).toEqual({ input: { params: { id: 7 }, body: { amount: 5 } } });

    const invalid = await request(app)
      .post('/orders/7/pay')
      .set('Authorization', 'Bearer ok')
      .send({ amount: 'five' })
      .expect(400);

    expect(invalid.body.error.details.errors[0].path).toEqual(['body', 'amount']);
  });

  describe('with a controller action that never calls route.parseInput', () => {
    beforeEach(() => {
      ship.mockClear();
    });

    const send = (id: string, body: object, headers: Record<string, string>) =>
      request(app).post(`/orders/${id}/ship`).set(headers).send(body);

    test('answers 401 or 403 before it parses', async () => {
      await send('abc', { carrier: 5 }, {}).expect(401);
      await send('abc', { carrier: 5 }, { Authorization: 'Bearer ok' }).expect(403);

      expect(ship).not.toHaveBeenCalled();
    });

    test('answers 400 after the policies, and never runs the action', async () => {
      const res = await send(
        'abc',
        { carrier: 5 },
        { Authorization: 'Bearer ok', 'x-allow': 'yes' }
      ).expect(400);

      expect(res.body.error.name).toBe('ValidationError');
      expect(
        res.body.error.details.errors.map(({ path }: { path: string[] }) => path.join('.'))
      ).toEqual(['params.id', 'body.carrier']);
      expect(ship).not.toHaveBeenCalled();
    });

    test('runs the action with the raw values of a valid request', async () => {
      const res = await send(
        '7',
        { carrier: 'ups' },
        { Authorization: 'Bearer ok', 'x-allow': 'yes' }
      ).expect(200);

      expect(res.body).toEqual({ raw: { params: { id: '7' }, body: { carrier: 'ups' } } });
      expect(ship).toHaveBeenCalledTimes(1);
    });
  });

  describe('parses a request once', () => {
    beforeEach(() => {
      countParse.mockClear();
    });

    test('for a controller action that calls route.parseInput twice', async () => {
      const res = await request(app)
        .get('/counted/7')
        .set('Authorization', 'Bearer ok')
        .expect(200);

      expect(res.body).toEqual({ input: { params: { id: 7 } }, same: true });
      expect(countParse).toHaveBeenCalledTimes(1);
    });

    test('for a function handler', async () => {
      const res = await request(app)
        .get('/counted-function/7')
        .set('Authorization', 'Bearer ok')
        .expect(200);

      expect(res.body.input).toEqual({ params: { id: 7 } });
      expect(countParse).toHaveBeenCalledTimes(1);
    });

    test('per request, not per route', async () => {
      await request(app).get('/counted/7').set('Authorization', 'Bearer ok').expect(200);
      await request(app).get('/counted/8').set('Authorization', 'Bearer ok').expect(200);

      expect(countParse).toHaveBeenCalledTimes(2);
    });

    test('for a policy that calls route.parseInput with the policy context', async () => {
      const res = await request(app)
        .get('/policy-parsed?page=2')
        .set('Authorization', 'Bearer ok')
        .expect(200);

      expect(res.body.input).toEqual({ query: { page: 2 } });
      expect(countParse).toHaveBeenCalledTimes(1);
    });
  });

  test('parses only the schemas the route declares, not the params registration adds', async () => {
    const res = await request(app)
      .get('/search?page=2&term=shoes')
      .set('Authorization', 'Bearer ok')
      .expect(200);

    expect(res.body.input).toEqual({ query: { page: 2 } });
    expect(res.body.raw.query).toEqual({ page: '2', term: 'shoes' });
  });

  test('authenticates before it parses', async () => {
    await request(app).post('/orders/abc/refunds').send({ amount: '5' }).expect(401);
    await request(app).post('/orders/abc/pay').send({ amount: '5' }).expect(401);
  });

  test('runs the policies and the route middlewares before it parses', async () => {
    // The policy denies a request without `x-allow`, the middleware turns a string amount into a number.
    await request(app)
      .post('/orders/abc/guarded-refunds')
      .set('Authorization', 'Bearer ok')
      .send({ amount: 'five' })
      .expect(403);

    const res = await request(app)
      .post('/orders/7/guarded-refunds')
      .set('Authorization', 'Bearer ok')
      .set('x-allow', 'yes')
      .send({ amount: '5' })
      .expect(200);

    expect(res.body.input).toEqual({ params: { id: 7 }, body: { amount: 5 } });
  });

  test('answers 400, not 415, to a POST without a body when the body is required', async () => {
    const withoutBody = await request(app)
      .post('/orders/7/refunds')
      .set('Authorization', 'Bearer ok')
      .expect(400);

    expect(
      withoutBody.body.error.details.errors.map(({ path }: { path: string[] }) => path)
    ).toEqual([['body']]);

    // `Content-Length: 0` with a media type Koa does not match: still a request without a body.
    const empty = await request(app)
      .post('/orders/7/refunds')
      .set('Authorization', 'Bearer ok')
      .set('Content-Type', 'text/plain')
      .send('')
      .expect(400);

    expect(empty.body.error.details.errors.map(({ path }: { path: string[] }) => path)).toEqual([
      ['body'],
    ]);
  });

  test('answers 400 for an asynchronous refinement that fails', async () => {
    const res = await request(app)
      .post('/coupons')
      .set('Authorization', 'Bearer ok')
      .send({ code: 'taken' })
      .expect(400);

    expect(res.body.error).toMatchObject({ name: 'ValidationError', message: 'Code already used' });
    expect(res.body.error.details.errors[0].path).toEqual(['body', 'code']);

    const valid = await request(app)
      .post('/coupons')
      .set('Authorization', 'Bearer ok')
      .send({ code: 'free' })
      .expect(200);

    expect(valid.body.input).toEqual({ body: { code: 'free' } });
  });

  describe('when addInputParams merged a JSON body into a route that declares none', () => {
    test('a GET request passes', async () => {
      expect(showRoute.request.body).toBeDefined();

      const res = await request(app).get('/orders/7').set('Authorization', 'Bearer ok').expect(200);

      expect(res.body.input).toEqual({ params: { id: 7 } });
    });

    test('a GET request to a controller action passes', async () => {
      const res = await request(app)
        .get('/orders/7/status')
        .set('Authorization', 'Bearer ok')
        .expect(200);

      expect(res.body.input).toEqual({ params: { id: 7 } });
    });

    test('a POST request passes, and its body is not in the parsed request', async () => {
      await request(app).post('/orders/7/cancel').set('Authorization', 'Bearer ok').expect(200);

      const res = await request(app)
        .post('/orders/7/cancel')
        .set('Authorization', 'Bearer ok')
        .send({ clientMutationId: 'abc' })
        .expect(200);

      expect(res.body.input).toEqual({ params: { id: 7 } });
      expect(res.body.raw.body).toEqual({ clientMutationId: 'abc' });
    });

    test('a multipart or form request passes as a request without a body', async () => {
      const multipart = await request(app)
        .post('/orders/7/cancel')
        .set('Authorization', 'Bearer ok')
        .field('reason', 'late')
        .expect(200);

      expect(multipart.body.input).toEqual({ params: { id: 7 } });
      expect(multipart.body.raw.body).toEqual({ reason: 'late' });

      const form = await request(app)
        .post('/orders/7/cancel')
        .set('Authorization', 'Bearer ok')
        .type('form')
        .send({ reason: 'late' })
        .expect(200);

      expect(form.body.input).toEqual({ params: { id: 7 } });
    });
  });

  describe('when addQueryParams and addInputParams merged params into the route', () => {
    const send = (path: string, body: unknown) =>
      request(app)
        .post(path)
        .set('Authorization', 'Bearer ok')
        .send(body as object);

    test('keeps the refinement of a declared body', async () => {
      const res = await send('/ranges', { min: 5, max: 1 }).expect(400);

      expect(res.body.error.details.errors).toMatchObject([
        { path: ['body', 'min'], message: 'min must not exceed max' },
      ]);

      const valid = await send('/ranges', { min: 1, max: 5 }).expect(200);

      expect(valid.body.input).toEqual({ body: { min: 1, max: 5 } });
    });

    test('keeps a strict body strict', async () => {
      const res = await send('/strict', { amount: 5, clientMutationId: 'abc' }).expect(400);

      expect(res.body.error.details.errors).toMatchObject([{ path: ['body'] }]);
    });

    test('parses a union, an array and an optional body as declared', async () => {
      expect((await send('/payments', { iban: 'FR76' }).expect(200)).body.input).toEqual({
        body: { iban: 'FR76' },
      });
      expect((await send('/batches', [{ id: 1 }]).expect(200)).body.input).toEqual({
        body: [{ id: 1 }],
      });

      const withoutBody = await request(app)
        .post('/notes')
        .set('Authorization', 'Bearer ok')
        .expect(200);

      expect(withoutBody.body.input).toEqual({});
    });

    test('answers 415 to a JSON request on a route that declares only a multipart body', async () => {
      const res = await send('/uploads', { name: 'a' }).expect(415);

      expect(res.body.error.message).toBe('Request body must be sent as multipart/form-data');

      const multipart = await request(app)
        .post('/uploads')
        .set('Authorization', 'Bearer ok')
        .field('name', 'a')
        .expect(200);

      expect(multipart.body.input).toEqual({ body: { name: 'a' } });
    });

    test('does not require the merged params, and leaves them out of the parsed request', async () => {
      const res = await request(app)
        .get('/catalog?page=2')
        .set('Authorization', 'Bearer ok')
        .expect(200);

      expect(res.body.input).toEqual({ query: { page: 2 } });

      const withParam = await send('/ranges', { min: 1, max: 5, clientMutationId: 'abc' }).expect(
        200
      );

      expect(withParam.body.input).toEqual({ body: { min: 1, max: 5 } });
      expect(withParam.body.raw.body).toEqual({ min: 1, max: 5, clientMutationId: 'abc' });
    });
  });

  test('rejects a body media type written with parameters or in upper case', () => {
    for (const mediaType of ['application/json; charset=utf-8', 'Application/JSON']) {
      expect(() =>
        createRoute({
          method: 'POST',
          path: '/orders',
          request: { body: { [mediaType]: z.object({ amount: z.number() }) } },
          handler: echo,
        })
      ).toThrow(
        `createRoute POST /orders: request.body: write "${mediaType}" as "application/json".`
      );
    }
  });

  test('leaves routes created without the helper unchanged', async () => {
    const res = await request(app).get('/legacy/abc').set('Authorization', 'Bearer ok').expect(200);

    expect(res.body).toEqual({ raw: { params: { id: 'abc' }, query: {}, body: {} } });
  });

  describe('with a body that has many issues', () => {
    const sendItems = (count: number) =>
      request(app)
        .post('/batches')
        .set('Authorization', 'Bearer ok')
        .set('Content-Type', 'application/json')
        .send(`[${Array.from({ length: count }, () => '0').join(',')}]`);

    test('lists the first 100 issues and their total', async () => {
      const res = await sendItems(1000).expect(400);

      expect(res.body.error.details.errors).toHaveLength(100);
      expect(res.body.error.details.total).toBe(1000);
    });

    test('answers 400, not 500, when zod overflows the stack collecting the issues', async () => {
      const res = await sendItems(130_000).expect(400);

      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: 'Too many validation errors',
      });
    });
  });

  test('parses `{}` for a body sent with a DELETE request, which the body middleware skips', async () => {
    const res = await request(app)
      .delete('/notes/7')
      .set('Authorization', 'Bearer ok')
      .send({ reason: 'duplicate' })
      .expect(400);

    expect(res.body.error.details.errors).toMatchObject([
      { path: ['body', 'reason'], message: 'Invalid input: expected string, received undefined' },
    ]);
  });

  test('rejects a params key that the path has no parameter for', () => {
    expect(() =>
      createRoute({
        method: 'GET',
        path: '/orders/:id',
        request: { params: { orderId: z.string() } },
        handler: echo,
      })
    ).toThrow(
      'createRoute GET /orders/:id: request.params.orderId: the path /orders/:id has no :orderId parameter.'
    );
  });

  test('rejects a body media type that the body middleware does not parse', () => {
    expect(() =>
      createRoute({
        method: 'POST',
        path: '/orders',
        request: { body: { 'application/xml': z.object({ amount: z.number() }) } },
        handler: echo,
      })
    ).toThrow(
      `createRoute POST /orders: request.body: Strapi's body middleware does not parse "application/xml"`
    );
  });

  test('names the part of a declaration that is not a zod 4 schema', () => {
    expect(() =>
      createRoute({
        method: 'GET',
        path: '/orders',
        request: { query: { page: { _def: {} } as never } },
        handler: echo,
      })
    ).toThrow('createRoute GET /orders: request.query.page must be a zod 4 schema.');
  });

  test('rejects z.file() and points to ctx.request.files', () => {
    expect(() =>
      createRoute({
        method: 'POST',
        path: '/uploads/avatar',
        request: { body: { 'multipart/form-data': z.object({ file: z.file() }) } },
        handler: echo,
      })
    ).toThrow(
      'createRoute POST /uploads/avatar: request.body["multipart/form-data"]: koa-body puts uploaded files on ctx.request.files'
    );
  });

  test('accepts a recursive query schema written with getters', () => {
    const Filter = z.object({
      name: z.string().optional(),
      get and() {
        return z.array(Filter).optional();
      },
    });

    expect(() =>
      createRoute({
        method: 'GET',
        path: '/orders',
        request: { query: { filters: Filter.optional() } },
        handler: echo,
      })
    ).not.toThrow();
  });

  test('rejects a schema that can never accept a query string value', () => {
    expect(() =>
      createRoute({
        method: 'GET',
        path: '/orders',
        request: { query: { page: z.number() } },
        handler: echo,
      })
    ).toThrow(
      'createRoute GET /orders: request.query.page: query values are strings, so z.number() fails on every value. Use z.coerce.number() instead.'
    );
  });

  test('documents the route in OpenAPI from the same schemas', () => {
    const route = createRoute({
      method: 'POST',
      path: '/orders/:id/refunds',
      request: {
        params: { id: z.coerce.number().int() },
        query: { notify: z.stringbool().optional() },
        body: { 'application/json': z.object({ amount: z.number().positive() }) },
      },
      handler: echo,
    });
    const strapi = {
      // Strapi adds `info` when it loads the routes of an API.
      apis: {
        order: {
          routes: {
            order: {
              type: 'content-api',
              routes: [{ ...route, info: { apiName: 'order', type: 'content-api' } }],
            },
          },
        },
      },
      plugins: {},
      admin: { routes: {} },
      config: {
        get: (key: string, defaultValue?: unknown) =>
          key === 'info' ? { name: 'app', version: '0.0.0' } : defaultValue,
      },
      contentAPISchemaRegistry: new Map(),
    } as unknown as Core.Strapi;

    const { document } = generate(strapi, { type: 'content-api' });
    const operation = document.paths?.['/orders/{id}/refunds']?.post;

    expect(operation?.parameters).toMatchObject([
      { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
      { name: 'notify', in: 'query', required: false, schema: { type: 'boolean' } },
    ]);
    expect(operation?.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { type: 'object', properties: { amount: { type: 'number' } } },
        },
      },
    });
  });

  test('checks the schemas of a controller-action route when it is created', () => {
    expect(() =>
      createRoute({
        method: 'GET',
        path: '/orders/:id',
        handler: 'api::order.order.findOne',
        request: { params: { id: z.number() } },
      })
    ).toThrow('createRoute GET /orders/:id: request.params.id: params values are strings');
  });

  test('rejects a params schema that is not a string schema, naming the route and the param', () => {
    expect(() =>
      createRoute({
        method: 'GET',
        path: '/orders/:ids',
        handler: 'api::order.order.find',
        request: { params: { ids: z.array(z.string()) } },
      })
    ).toThrow(
      'createRoute GET /orders/:ids: request.params.ids: params values are strings, so an array schema never matches.'
    );
  });

  test('rejects a handler that is neither a function nor an action name', () => {
    expect(() =>
      createRoute({
        method: 'GET',
        path: '/orders',
        handler: [echo] as any,
      })
    ).toThrow(
      'createRoute GET /orders: the handler must be a function or a controller action name'
    );
  });
});

describe('route listing, serialization and OpenAPI', () => {
  // A Strapi app reduced to what route registration, `getRoutesMap` and OpenAPI read. Its routes go
  // through the real `server.initRouting()`.
  const createRegisteredApp = (
    routes: Core.RouteInput[],
    register: (app: Core.Strapi) => void = () => undefined
  ) => {
    const app: any = {
      config: {
        get(key: string, defaultValue?: unknown) {
          if (key === 'api.rest.prefix') return '/api';
          if (key === 'info') return { name: 'app', version: '0.0.0' };
          return defaultValue;
        },
      },
      get: (name: string) => (name === 'policies' ? { resolve: () => [] } : undefined),
      log: { error: () => undefined },
      dirs: { app: { root: os.tmpdir() } },
      admin: { routes: {} },
      plugins: {},
      apis: { order: { routes: { order: { type: 'content-api', routes } } } },
      controller(uid: string) {
        return uid === 'api::order.order' ? orderController : undefined;
      },
      contentAPISchemaRegistry: new Map(),
    };

    app.api = (name: string) => app.apis[name];
    app.contentAPI = createContentAPI(app);
    register(app);
    app.server = createServer(app);
    app.server.initRouting();

    return app;
  };

  test('document the declared schemas and the params that registration merges', async () => {
    const route = createRoute({
      method: 'POST',
      path: '/ranges',
      request: { body: { 'application/json': z.object({ min: z.number(), max: z.number() }) } },
      handler: echo,
    });

    const app = createRegisteredApp([route], ({ contentAPI }) => {
      contentAPI.addQueryParams({ tag: { schema: (zod) => zod.string().optional() } });
      contentAPI.addInputParams({
        clientMutationId: { schema: (zod) => zod.string().optional() },
      });
    });

    try {
      const { document } = generate(app, { type: 'content-api' });
      const operation = document.paths?.['/ranges']?.post;

      expect(operation?.parameters).toMatchObject([{ name: 'tag', in: 'query' }]);
      expect(operation?.requestBody).toMatchObject({
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                min: { type: 'number' },
                max: { type: 'number' },
                clientMutationId: { type: 'string' },
              },
            },
          },
        },
      });
    } finally {
      await app.server.destroy();
    }
  });

  test('do not carry parseInput', async () => {
    const route = createRoute({
      method: 'POST',
      path: '/orders/:id/pay',
      handler: 'api::order.order.pay',
      request: { params: { id: z.coerce.number().int() } },
    });

    expect(typeof route.parseInput).toBe('function');
    expect(Object.keys(route)).not.toContain('parseInput');
    expect({ ...route }).not.toHaveProperty('parseInput');
    expect(sanitizeRouteForSerialization(route)).not.toHaveProperty('parseInput');

    const app = createRegisteredApp([route]);

    try {
      const routesMap = await app.contentAPI.getRoutesMap();

      // Registration generates the permission scope from the action name.
      expect(routesMap['api::order']).toEqual([
        expect.objectContaining({
          method: 'POST',
          path: '/api/orders/:id/pay',
          handler: 'api::order.order.pay',
          config: { auth: { scope: ['api::order.order.pay'] } },
        }),
      ]);
      expect(JSON.stringify(routesMap)).not.toContain('parseInput');

      const { document } = generate(app, { type: 'content-api' });

      expect(document.paths?.['/orders/{id}/pay']?.post?.parameters).toMatchObject([
        { name: 'id', in: 'path', schema: { type: 'integer' } },
      ]);
      expect(JSON.stringify(document)).not.toContain('parseInput');
    } finally {
      await app.server.destroy();
    }
  });
});

describe('the content API helpers on a created route', () => {
  const model = {
    uid: 'api::order.order',
    modelType: 'contentType',
    kind: 'collectionType',
    info: { singularName: 'order', pluralName: 'orders', displayName: 'Order' },
    options: {},
    attributes: { title: { type: 'string' }, urgent: { type: 'boolean' } },
  };

  const contentAPI = createContentAPI({
    getModel: () => model,
    sanitizers: { get: () => [] },
    validators: { get: () => [] },
  } as unknown as Core.Strapi);

  // `urgent` does not accept its own output: a second parse fails on the boolean.
  const urgentRoute = createRoute({
    method: 'POST',
    path: '/urgent-orders',
    handler: 'api::order.order.urgent',
    request: {
      body: { 'application/json': z.object({ title: z.string(), urgent: z.stringbool() }) },
    },
  });

  const PARSED_REQUEST = Symbol.for('strapi.route.parsedRequest');

  // `notify` is not an attribute of the content type: only the route declares it.
  const optionalBodyRoute = createRoute({
    method: 'POST',
    path: '/optional-body-orders',
    handler: 'api::order.order.optionalBody',
    request: {
      body: {
        'application/json': z.object({ title: z.string(), notify: z.stringbool() }).optional(),
      },
    },
  });

  // A JSON and a form body: `notify` is a key of the JSON schema only.
  const mixedBodyRoute = createRoute({
    method: 'POST',
    path: '/mixed-body-orders',
    handler: 'api::order.order.mixedBody',
    request: {
      body: {
        'application/json': z.object({ title: z.string(), notify: z.stringbool().optional() }),
        'application/x-www-form-urlencoded': z.object({ title: z.string() }),
      },
    },
  });

  // Core actions hand `body.data` to the helpers. `notify` is a root key of the body.
  const dataBodyRoute = createRoute({
    method: 'POST',
    path: '/data-body-orders',
    handler: 'api::order.order.dataBody',
    request: {
      body: {
        'application/json': z.object({
          data: z.looseObject({ title: z.string() }),
          notify: z.stringbool().optional(),
        }),
      },
    },
  });

  // Runs both helpers with `strictParams`, on a copy of the data, as a controller action does.
  const checkInput = async (ctx: any, data: Record<string, unknown>) => {
    const options = { route: ctx.state.route, strictParams: true };

    return {
      sanitized: await contentAPI.sanitize.input({ ...data }, model as any, options),
      error: await contentAPI.validate.input({ ...data }, model as any, options).then(
        () => null,
        (error: Error) => error.message
      ),
    };
  };

  const controller = {
    // A request that sends `x-parse: no` stands for an action that never calls `parseInput`.
    async urgent(ctx: any) {
      const body =
        ctx.get('x-parse') === 'no' ? ctx.request.body : (await urgentRoute.parseInput(ctx)).body;

      return {
        recorded: PARSED_REQUEST in ctx.state.route,
        sanitized: await contentAPI.sanitize.input(body, model as any, { route: ctx.state.route }),
      };
    },
    async optionalBody(ctx: any) {
      const { body } = await optionalBodyRoute.parseInput(ctx);

      return {
        declared: await checkInput(ctx, body ?? {}),
        undeclared: await checkInput(ctx, { ...body, other: 'x' }),
      };
    },
    async mixedBody(ctx: any) {
      await mixedBodyRoute.parseInput(ctx);

      // The raw body, which only the schema of its media type parsed.
      return checkInput(ctx, ctx.request.body);
    },
    async dataBody(ctx: any) {
      const { body } = await dataBodyRoute.parseInput(ctx);

      return checkInput(ctx, body.data);
    },
  };

  // Hands the parsed query and body to the helpers twice: with the route of the request, and with a
  // route that has the same `request` but was not created with `createRoute`, so it records no parse.
  const urgentQueryRoute = createRoute({
    method: 'POST',
    path: '/urgent-query-orders',
    request: {
      query: { urgent: z.stringbool() },
      body: { 'application/json': z.object({ title: z.string(), urgent: z.stringbool() }) },
    },
    async handler(ctx) {
      const sanitizeParsed = async (route: RouteLike) => ({
        query: await contentAPI.sanitize.query(ctx.input.query, model as any, { route }),
        body: await contentAPI.sanitize.input(ctx.input.body, model as any, { route }),
      });

      return {
        created: await sanitizeParsed(ctx.state.route),
        plain: await sanitizeParsed({ request: ctx.state.route.request }),
      };
    },
  });

  // With a function handler, the wrapper parses before the handler runs.
  const urgentFunctionRoute = createRoute({
    method: 'POST',
    path: '/urgent-function-orders',
    request: urgentRoute.request,
    async handler(ctx) {
      return {
        sanitized: await contentAPI.sanitize.input(ctx.input.body, model as any, {
          route: ctx.state.route,
        }),
      };
    },
  });

  let app: http.Server;

  beforeAll(async () => {
    app = await listen(
      createApp(
        [
          urgentRoute,
          urgentFunctionRoute,
          urgentQueryRoute,
          optionalBodyRoute,
          mixedBodyRoute,
          dataBodyRoute,
        ],
        { 'api::order.order': controller }
      )
    );
  });

  afterAll(() => {
    app.close();
  });

  const post = (body: object, headers: Record<string, string> = {}) =>
    request(app).post('/urgent-orders').set('Authorization', 'Bearer ok').set(headers).send(body);

  test('do not parse the declared keys again after the route parsed the request', async () => {
    const res = await post({ title: 't', urgent: 'true' }).expect(200);

    expect(res.body).toEqual({ recorded: true, sanitized: { title: 't', urgent: true } });
  });

  test('do not parse the declared keys again in a function handler', async () => {
    const res = await request(app)
      .post('/urgent-function-orders')
      .set('Authorization', 'Bearer ok')
      .send({ title: 't', urgent: 'true' })
      .expect(200);

    expect(res.body.sanitized).toEqual({ title: 't', urgent: true });
  });

  test('keep a transformed key of ctx.input.query and ctx.input.body, which a route without the record drops', async () => {
    const res = await request(app)
      .post('/urgent-query-orders?urgent=true')
      .set('Authorization', 'Bearer ok')
      .send({ title: 't', urgent: 'false' })
      .expect(200);

    // `z.stringbool()` does not accept its own output, the boolean.
    expect(res.body.created).toEqual({
      query: { urgent: true },
      body: { title: 't', urgent: false },
    });
    // Without the record, the helpers parse the booleans again and drop the keys without an error.
    expect(res.body.plain).toEqual({ query: {}, body: { title: 't' } });
  });

  test('parse the declared keys of a request whose action never read the parsed request', async () => {
    // After the requests above: the mark is on the route of one request, not on the route.
    const res = await post({ title: 't', urgent: 'true' }, { 'x-parse': 'no' }).expect(200);

    // The action hands the raw values: the helpers parse them, as on any route.
    expect(res.body).toEqual({ recorded: false, sanitized: { title: 't', urgent: true } });
    expect(Object.getOwnPropertySymbols(urgentRoute)).not.toContain(PARSED_REQUEST);
  });

  test('never hand an invalid declared value to an action that does not read the parsed request', async () => {
    const res = await post({ title: 't', urgent: 'maybe' }, { 'x-parse': 'no' }).expect(400);

    expect(res.body.error.details.errors[0].path).toEqual(['body', 'urgent']);
  });

  test('accept a declared key of an optional JSON body that the content type does not have', async () => {
    const res = await request(app)
      .post('/optional-body-orders')
      .set('Authorization', 'Bearer ok')
      .send({ title: 't', notify: 'false' })
      .expect(200);

    expect(res.body.declared).toEqual({ sanitized: { title: 't', notify: false }, error: null });
    // A key that the route does not declare is still removed and rejected.
    expect(res.body.undeclared).toEqual({
      sanitized: { title: 't', notify: false },
      error: 'Invalid key other',
    });
  });

  test('parse a key of the JSON schema again in a form request, which the form schema parsed', async () => {
    const form = await request(app)
      .post('/mixed-body-orders')
      .set('Authorization', 'Bearer ok')
      .type('form')
      .send('title=t&notify=maybe')
      .expect(200);

    expect(form.body).toEqual({ sanitized: { title: 't' }, error: expect.any(String) });

    // A JSON request: the JSON schema parsed `notify`, the helpers leave it as it is.
    const json = await request(app)
      .post('/mixed-body-orders')
      .set('Authorization', 'Bearer ok')
      .send({ title: 't', notify: 'true' })
      .expect(200);

    expect(json.body).toEqual({ sanitized: { title: 't', notify: 'true' }, error: null });
  });

  test('skip a declared root key in body.data too, where no schema parsed it', async () => {
    // A known limit: the record holds the declared key names, not the object that the schema parsed.
    const res = await request(app)
      .post('/data-body-orders')
      .set('Authorization', 'Bearer ok')
      .send({ data: { title: 't', notify: { not: 'a boolean' } } })
      .expect(200);

    expect(res.body).toEqual({
      sanitized: { title: 't', notify: { not: 'a boolean' } },
      error: null,
    });
  });
});

describe('the content API helpers on a route not created with createRoute', () => {
  const model = {
    uid: 'api::coupon.coupon',
    modelType: 'contentType',
    kind: 'collectionType',
    info: { singularName: 'coupon', pluralName: 'coupons', displayName: 'Coupon' },
    options: {},
    attributes: { title: { type: 'string' } },
  };

  const contentAPI = createContentAPI({
    getModel: () => model,
    sanitizers: { get: () => [] },
    validators: { get: () => [] },
  } as unknown as Core.Strapi);

  const plainRoute = {
    method: 'POST',
    path: '/plain-coupons',
    handler: 'api::coupon.coupon.redeem',
    info: {},
  } as Core.Route;

  // The helpers used to parse route params synchronously: zod threw "Encountered Promise during
  // synchronous parse" for an asynchronous refinement, which answered 500.
  const code = z
    .string()
    .refine(async (value) => value !== 'taken', 'Code already used')
    .optional();

  const paramsAPI = createContentAPI({} as Core.Strapi);
  paramsAPI.addQueryParams({ code: { schema: code } });
  paramsAPI.addInputParams({ code: { schema: code } });
  paramsAPI.applyExtraParamsToRoutes([plainRoute]);

  const controller = {
    async redeem(ctx: any) {
      const options = { route: ctx.state.route, strictParams: true };

      await contentAPI.validate.query(ctx.query, model as any, options);
      await contentAPI.validate.input(ctx.request.body, model as any, options);

      return {
        query: await contentAPI.sanitize.query(ctx.query, model as any, options),
        body: await contentAPI.sanitize.input(ctx.request.body, model as any, options),
      };
    },
  };

  let app: http.Server;

  beforeAll(async () => {
    app = await listen(createApp([plainRoute], { 'api::coupon.coupon': controller }));
  });

  afterAll(() => {
    app.close();
  });

  test('run an asynchronous refinement of the params that addQueryParams and addInputParams add', async () => {
    const valid = await request(app)
      .post('/plain-coupons?code=free')
      .set('Authorization', 'Bearer ok')
      .send({ title: 't', code: 'free' })
      .expect(200);

    expect(valid.body).toEqual({ query: { code: 'free' }, body: { title: 't', code: 'free' } });

    const invalid = await request(app)
      .post('/plain-coupons?code=taken')
      .set('Authorization', 'Bearer ok')
      .send({ title: 't' })
      .expect(400);

    expect(invalid.body.error).toMatchObject({ name: 'ValidationError' });
  });
});
