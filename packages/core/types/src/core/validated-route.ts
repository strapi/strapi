import type Koa from 'koa';
import type { z } from 'zod/v4';

import type { Simplify } from '../utils';
import type { HTTPMediaRecord, RouteRequest } from './route';

type ValidatedShape<TShape> =
  TShape extends Record<string, z.ZodType> ? z.output<z.ZodObject<TShape>> : never;

type ValidatedBody<TBody> = TBody extends HTTPMediaRecord
  ? { [TMediaType in keyof TBody]: z.output<TBody[TMediaType]> }[keyof TBody]
  : never;

type RequestPart = 'params' | 'query' | 'body';

type PartOutput<TPart, TValue> = TPart extends 'body'
  ? ValidatedBody<TValue>
  : ValidatedShape<TValue>;

// Whether the parser always leaves a declared part out of the parsed request: a part set to
// `undefined`, or a body with no media type.
type IsOmittedPart<TPart, TValue> = [TValue] extends [undefined]
  ? true
  : TPart extends 'body'
    ? [keyof Exclude<TValue, undefined>] extends [never]
      ? true
      : false
    : false;

// The declared parts that the parsed request can have.
type ParsedPart<TRequest> = {
  [TPart in keyof TRequest & RequestPart]-?: IsOmittedPart<TPart, TRequest[TPart]> extends true
    ? never
    : TPart;
}[keyof TRequest & RequestPart];

// Of those, the parts that a request declaration of this type can leave out: an optional part, or
// a part whose type includes `undefined`, such as each part of `Core.RouteRequest`.
type PossiblyAbsentPart<TRequest> = {
  [TPart in ParsedPart<TRequest>]-?: undefined extends TRequest[TPart] ? TPart : never;
}[ParsedPart<TRequest>];

/**
 * The request values a route handler receives on `ctx.input` after `factories.createRoute` parsed
 * them with the route's `request` schemas: the zod output of each declared part.
 *
 * A part the route does not declare is not a key: `ctx.input.query` is a type error on a route
 * without `request.query`. Neither is a part set to `undefined` or a body with no media type, which
 * the parser leaves out. A part that the declaration type can leave out, such as each part of
 * `Core.RouteRequest`, is an optional key. A body declared for several media types is the union of
 * their outputs.
 */
export type ValidatedRouteInput<TRequest extends RouteRequest> = Simplify<
  {
    [TPart in Exclude<ParsedPart<TRequest>, PossiblyAbsentPart<TRequest>>]: PartOutput<
      TPart,
      TRequest[TPart]
    >;
  } & {
    [TPart in PossiblyAbsentPart<TRequest>]?: PartOutput<TPart, TRequest[TPart]>;
  }
>;

/**
 * The parsed request of a route, as `route.parseInput(ctx)` returns it for a route created with
 * `factories.createRoute`.
 *
 * @example
 * export const payRoute = factories.createRoute({ method: 'POST', path: '/orders/:id/pay',
 *   handler: 'api::order.order.pay', request: { params: { id: z.coerce.number() } } });
 *
 * type PayInput = Core.ValidatedRouteInputOf<typeof payRoute>; // { params: { id: number } }
 */
export type ValidatedRouteInputOf<TRoute extends { request?: RouteRequest }> = ValidatedRouteInput<
  NonNullable<TRoute['request']>
>;

/**
 * The Koa context of a handler of a route created with `factories.createRoute`: the usual context plus the
 * parsed request on `input`. `ctx.params`, `ctx.query` and `ctx.request.body` keep their raw values.
 */
export type ValidatedRouteContext<TRequest extends RouteRequest> = Koa.ParameterizedContext & {
  input: ValidatedRouteInput<TRequest>;
};

export type ValidatedRouteHandler<TRequest extends RouteRequest> = (
  ctx: ValidatedRouteContext<TRequest>,
  next: Koa.Next
) => unknown;
