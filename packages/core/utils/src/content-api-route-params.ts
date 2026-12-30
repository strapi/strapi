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

const getShapeKeys = (schema: unknown): string[] => {
  if (typeof schema !== 'object' || schema === null || !('shape' in schema)) return [];
  const { shape } = schema as { shape: unknown };
  return typeof shape === 'object' && shape !== null ? Object.keys(shape) : [];
};

/** Root-level keys from the route's request.body['application/json'] schema shape (for Zod object schemas). */
export function getExtraRootKeysFromRouteBody(route?: RouteLike): string[] {
  return getShapeKeys(route?.request?.body?.['application/json']);
}

// The zod 4 wrappers of an object schema that still parse its keys at the root of the body.
const OBJECT_WRAPPERS = new Set(['optional', 'nullable', 'default']);

/** The schema that `.optional()`, `.nullable()` and `.default()` wrap, at any depth. */
const unwrapObjectSchema = (schema: unknown): unknown => {
  let current = schema;

  while (typeof current === 'object' && current !== null) {
    const def = (current as { _zod?: { def?: { type?: unknown; innerType?: unknown } } })._zod?.def;

    if (typeof def?.type !== 'string' || !OBJECT_WRAPPERS.has(def.type)) break;

    current = def.innerType;
  }

  return current;
};

type RouteRequestLike = NonNullable<RouteLike['request']>;

// `Symbol.for`: an app can load more than one copy of @strapi/utils.
const PARSED_REQUEST = Symbol.for('strapi.route.parsedRequest');

type ParsedRoute = RouteLike & { [PARSED_REQUEST]?: RouteRequestLike };

/**
 * Records on the route of the current request (`ctx.state.route`) that the `request` schemas
 * parsed this request. A route created with `factories.createRoute` calls it when its handler reads
 * the parsed request (`ctx.input` or `route.parseInput(ctx)`), with `body` only when its
 * `application/json` schema parsed the request body.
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

/**
 * Root keys of the `application/json` body schema that parsed the request body: the keys of its
 * object schema, also inside `.optional()`, `.nullable()` or `.default()`. Empty for other routes,
 * and for a request whose body this schema did not parse, such as a form request.
 */
export const getParsedRootKeysOfBody = (route?: RouteLike): string[] =>
  getShapeKeys(unwrapObjectSchema(getParsedRequest(route)?.body?.['application/json']));

/**
 * The root body keys that the helpers accept besides the attributes of the content type: the keys
 * of the route's JSON body schema, and the keys that the route parsed for the current request.
 */
export const getAllowedExtraRootKeysOfBody = (route?: RouteLike): string[] => [
  ...new Set([...getExtraRootKeysFromRouteBody(route), ...getParsedRootKeysOfBody(route)]),
];
