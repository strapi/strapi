/**
 * Type-level regression tests for `factories.createRoute`, compiled by `yarn test:ts`
 * (tsc -p tsconfig.json) and excluded from the build. Each block must compile; `@ts-expect-error`
 * marks the uses that must keep failing.
 */
import type { Core } from '@strapi/types';
import { z } from '@strapi/utils';

import { createCoreController, createRoute } from '../factories';

type Assert<T extends true> = T;
type IsEqual<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;
type IsAny<T> = 0 extends 1 & T ? true : false;

// The handler input is the zod output of each declared part.
export const refundRoute = createRoute({
  method: 'POST',
  path: '/orders/:id/refunds',
  request: {
    params: { id: z.coerce.number().int() },
    query: { notify: z.stringbool().optional(), reason: z.enum(['damaged', 'late']) },
    body: { 'application/json': z.object({ amount: z.number().positive() }) },
  },
  async handler(ctx) {
    const { params, query, body } = ctx.input;

    true satisfies Assert<IsEqual<typeof params, { id: number }>>;
    true satisfies Assert<IsEqual<typeof query, { notify?: boolean; reason: 'damaged' | 'late' }>>;
    true satisfies Assert<IsEqual<typeof body, { amount: number }>>;

    // @ts-expect-error unknown body key
    body.currency satisfies unknown;
    // @ts-expect-error unknown params key
    params.slug satisfies unknown;
    // @ts-expect-error unknown query key
    query.page satisfies unknown;

    // The raw request members keep their types.
    true satisfies Assert<IsAny<typeof ctx.request.body>>;

    return { orderId: params.id, amount: body.amount };
  },
});

// A function handler is wrapped: the route's handler is a middleware, not a string.
true satisfies Assert<IsEqual<(typeof refundRoute)['handler'], Core.MiddlewareHandler>>;
// @ts-expect-error the handler of a function-handler route is not a string
refundRoute.handler.split('.') satisfies unknown;

// A part the route does not declare is not a key of `ctx.input`.
export const listRoute = createRoute({
  method: 'GET',
  path: '/orders',
  request: { query: { page: z.coerce.number().int().min(1).default(1) } },
  handler(ctx) {
    true satisfies Assert<IsEqual<typeof ctx.input, { query: { page: number } }>>;

    // @ts-expect-error no params declared
    ctx.input.params satisfies unknown;
    // @ts-expect-error no body declared
    ctx.input.body satisfies unknown;

    return ctx.input.query.page;
  },
});

// Without `request`, `ctx.input` is empty.
export const pingRoute = createRoute({
  method: 'GET',
  path: '/ping',
  handler(ctx) {
    true satisfies Assert<IsEqual<typeof ctx.input, Record<never, never>>>;

    return 'pong';
  },
});

// A part set to `undefined`, or a body with no media type, is not in the parsed request: the
// runtime omits it.
export const emptyPartsRoute = createRoute({
  method: 'GET',
  path: '/orders/:id',
  request: { params: { id: z.coerce.number() }, query: undefined, body: {} },
  handler(ctx) {
    true satisfies Assert<IsEqual<typeof ctx.input, { params: { id: number } }>>;
  },
});

true satisfies Assert<
  IsEqual<
    Core.ValidatedRouteInput<{ query: undefined; body: Record<never, never> }>,
    Record<never, never>
  >
>;

// A part that the request type can leave out is an optional key: the parser returns it only when
// the declaration has it.
type OptionalBodyRequest = { body?: { 'application/json': z.ZodObject<{ title: z.ZodString }> } };

true satisfies Assert<
  IsEqual<Core.ValidatedRouteInput<OptionalBodyRequest>, { body?: { title: string } }>
>;
true satisfies Assert<
  IsEqual<
    Core.ValidatedRouteInput<{ query: { page: z.ZodNumber } | undefined }>,
    { query?: { page: number } }
  >
>;
true satisfies Assert<
  IsEqual<
    Core.ValidatedRouteInput<Core.RouteRequest>,
    {
      params?: Record<string, unknown>;
      query?: Record<string, unknown>;
      body?: unknown;
    }
  >
>;

// A route that reuses a request typed as `Core.RouteRequest` reads each part, possibly undefined.
const sharedRequest: Core.RouteRequest = {
  body: { 'application/json': z.object({ amount: z.number() }) },
};

export const sharedRoute = createRoute({
  method: 'POST',
  path: '/shared',
  request: sharedRequest,
  handler(ctx) {
    true satisfies Assert<IsEqual<typeof ctx.input.body, unknown>>;
    true satisfies Assert<IsEqual<typeof ctx.input.query, Record<string, unknown> | undefined>>;

    return ctx.input.body;
  },
});

// Without `config`, the route's `config` is the route config type, as on any route.
true satisfies Assert<IsEqual<(typeof pingRoute)['config'], Core.RouteConfig | undefined>>;

// A body declared for several media types is the union of their outputs.
export const uploadRoute = createRoute({
  method: 'POST',
  path: '/imports',
  request: {
    body: {
      'application/json': z.object({ url: z.url() }),
      'multipart/form-data': z.object({ name: z.string() }),
    },
  },
  handler(ctx) {
    true satisfies Assert<IsEqual<typeof ctx.input.body, { url: string } | { name: string }>>;
  },
});

// A route keeps its `config` as written and fits the router types.
export const configuredRoute = createRoute({
  method: 'GET',
  path: '/orders/stats',
  config: { auth: false, policies: ['global::is-owner'], middlewares: ['global::timer'] },
  handler() {
    return null;
  },
});

true satisfies Assert<
  IsEqual<NonNullable<(typeof configuredRoute)['config']>['policies'], ['global::is-owner']>
>;

// A route whose handler is a controller action keeps the action name, so Strapi generates its
// permission scope. The action parses with the route's own `parseInput`, which resolves to the input.
export const payRoute = createRoute({
  method: 'POST',
  path: '/orders/:id/pay',
  handler: 'api::order.order.pay',
  request: {
    params: { id: z.coerce.number().int() },
    body: { 'application/json': z.object({ data: z.object({ amount: z.number() }) }) },
  },
});

true satisfies Assert<IsEqual<(typeof payRoute)['handler'], 'api::order.order.pay'>>;

type PayInput = { params: { id: number }; body: { data: { amount: number } } };

// In a plain controller object.
export const orderController = {
  async pay(ctx) {
    const input = await payRoute.parseInput(ctx);

    true satisfies Assert<IsEqual<typeof input, PayInput>>;
    true satisfies Assert<IsEqual<typeof input, Core.ValidatedRouteInputOf<typeof payRoute>>>;

    // @ts-expect-error no query declared
    input.query satisfies unknown;
    // @ts-expect-error the id is a number
    input.params.id satisfies string;

    return input.body.data.amount;
  },
} satisfies Core.Controller;

// In a core controller, next to the sanitize helpers.
export const coreOrderController = createCoreController('api::order.order', {
  async pay(ctx) {
    const { params, body } = await payRoute.parseInput(ctx);
    const data = await this.sanitizeInput(body.data, ctx);

    true satisfies Assert<IsEqual<typeof params, { id: number }>>;

    return this.transformResponse({ id: params.id, data });
  },
});

// A policy of the route can parse with the policy context.
export const isOwner = async (policyContext: Core.PolicyContext) => {
  const { params } = await payRoute.parseInput(policyContext);

  true satisfies Assert<IsEqual<typeof params, { id: number }>>;

  return params.id > 0;
};

// A function-handler route has the same parser.
true satisfies Assert<
  IsEqual<
    ReturnType<(typeof refundRoute)['parseInput']>,
    Promise<Core.ValidatedRouteInputOf<typeof refundRoute>>
  >
>;

export const router: Core.RouterInput = {
  type: 'content-api',
  routes: [refundRoute, listRoute, pingRoute, uploadRoute, configuredRoute, payRoute],
};

// The created route keeps its `request` for reuse.
true satisfies Assert<
  IsEqual<Core.ValidatedRouteInputOf<typeof refundRoute>['params'], { id: number }>
>;

createRoute({
  method: 'GET',
  path: '/orders/:id',
  request: { params: { id: z.coerce.number() } },
  // @ts-expect-error a handler is a function or a controller action name
  handler: ['api::order.order.findOne'],
});
