import type { z } from 'zod/v4';

import { ALLOWED_QUERY_PARAM_KEYS } from './content-api-constants';

/**
 * Minimal route shape used by sanitize/validate to derive allowed extra query/input params
 * from the route's request schema. When present, extra keys are taken from route.request.query
 * / route.request.body and validated or sanitized with Zod.
 */
export interface RouteLike {
  request?: {
    query?: Record<string, z.ZodTypeAny>;
    body?: Record<string, z.ZodTypeAny>;
  };
}

/** Extra query param keys from the route's request.query (excluding core ALLOWED_QUERY_PARAM_KEYS). */
export function getExtraQueryKeysFromRoute(route?: RouteLike): string[] {
  if (!route?.request?.query) return [];
  const coreKeys = new Set<string>(ALLOWED_QUERY_PARAM_KEYS as readonly string[]);
  return Object.keys(route.request.query).filter((key) => !coreKeys.has(key));
}

/** Root-level keys from the route's request.body['application/json'] schema shape (for Zod object schemas). */
export function getExtraRootKeysFromRouteBody(route?: RouteLike): string[] {
  const bodySchema = route?.request?.body?.['application/json'];
  if (!bodySchema || typeof bodySchema !== 'object') return [];
  if (
    'shape' in bodySchema &&
    typeof (bodySchema as { shape: Record<string, unknown> }).shape === 'object'
  ) {
    return Object.keys((bodySchema as { shape: Record<string, unknown> }).shape);
  }
  return [];
}

type RouteRequestLike = NonNullable<RouteLike['request']>;

// `Symbol.for`: an app can load more than one copy of @strapi/utils.
const PARSED_REQUEST = Symbol.for('strapi.route.parsedRequest');

type ParsedRoute = RouteLike & { [PARSED_REQUEST]?: RouteRequestLike };

/**
 * Records on the route of the current request (`ctx.state.route`) that the `request` schemas
 * parsed this request. A route created with `factories.createRoute` calls it when its handler reads
 * the parsed request (`ctx.input` or `route.parseInput(ctx)`).
 *
 * The content API sanitizers and validators then accept the keys of `request` and do not parse
 * them again. A second parse fails on a value that its schema already transformed, such as the
 * boolean that `z.stringbool()` returns. They still parse the other keys of the route, which
 * `addQueryParams` and `addInputParams` added.
 *
 * The record covers the request, not a value: the helpers skip these keys in any object they
 * receive with this route.
 *
 * @internal First-party plumbing for `@strapi/core`, not app or plugin API.
 */
export const markRequestAsParsed = (route: RouteLike, request: RouteRequestLike): void => {
  (route as ParsedRoute)[PARSED_REQUEST] = request;
};

const getParsedRequest = (route?: RouteLike): RouteRequestLike | undefined =>
  (route as ParsedRoute | undefined)?.[PARSED_REQUEST];

/** Query keys that the route already parsed for the current request. Empty for other routes. */
export const getParsedQueryKeys = (route?: RouteLike): string[] =>
  Object.keys(getParsedRequest(route)?.query ?? {});

/** Root keys of the JSON body that the route already parsed for the current request. Empty for other routes. */
export const getParsedRootKeysOfBody = (route?: RouteLike): string[] =>
  getExtraRootKeysFromRouteBody({ request: getParsedRequest(route) });
