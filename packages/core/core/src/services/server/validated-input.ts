import createError from 'http-errors';
import { OPENAPI_SCHEMA_CONVERSION_OPTIONS } from '@strapi/openapi';
import type { Core } from '@strapi/types';
import { validateZodSchemaAsync, z } from '@strapi/utils';

import { isZodType } from '../../utils/zod';

// Reads the query from `ctx.request`: a policy context copies the own properties of the Koa context,
// so it has `request`, `params` and `state`, but not the `query` getter of the Koa context.
type RequestContext = {
  params?: Record<string, string | undefined>;
  request: {
    query?: unknown;
    body?: unknown;
    length?: number;
    is(types: string[]): string | false | null;
  };
};

type InputPart = 'params' | 'query' | 'body';

type RouteContext = Parameters<Core.MiddlewareHandler>[0];

/**
 * A parsed request. `mediaType` is the declared media type whose schema parsed the request body:
 * `undefined` when the request has no body, or when the route declares no body.
 */
export type ParsedRequest = { input: Record<string, unknown>; mediaType: string | undefined };

type Parser = (ctx: RequestContext) => Promise<ParsedRequest>;

// `Symbol.for`: an app can load more than one copy of @strapi/core.
const ROUTE_PARSER = Symbol.for('strapi.route.parseInput');

type RouteWithParser = { [ROUTE_PARSER]?: Core.MiddlewareHandler };

/**
 * Gives a route created with `factories.createRoute` the parse that the route chain runs right
 * before the handler. Enumerable: a copy of the route, such as `{ ...route }`, keeps it. A symbol
 * key: route listings and JSON serialization do not carry it.
 */
export const setRouteParser = (route: object, parse: (ctx: RouteContext) => Promise<unknown>) => {
  const parseMiddleware: Core.MiddlewareHandler = async (ctx, next) => {
    await parse(ctx);

    return next();
  };

  Object.defineProperty(route, ROUTE_PARSER, { value: parseMiddleware, enumerable: true });
};

/** The parse middleware of a route created with `factories.createRoute`, or `undefined`. */
export const getRouteParser = (route: object): Core.MiddlewareHandler | undefined =>
  (route as RouteWithParser)[ROUTE_PARSER];

// Request bodies whose values arrive as strings, like params and query values.
const FORM_MEDIA_TYPES = new Set(['multipart/form-data', 'application/x-www-form-urlencoded']);

// The media types that koa-body, the `strapi::body` middleware, parses, besides `text/*`. For another
// media type, the schema never receives the body.
const PARSED_MEDIA_TYPES = [
  'application/json',
  'application/json-patch+json',
  'application/vnd.api+json',
  'application/csp-report',
  'application/reports+json',
  ...FORM_MEDIA_TYPES,
];

const isParsedMediaType = (mediaType: string) =>
  PARSED_MEDIA_TYPES.includes(mediaType) || mediaType.startsWith('text/');

// A plain object: not `null`, an array, a primitive or a class instance such as a zod schema.
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

type SchemaDef = {
  type: string;
  coerce?: boolean;
  innerType?: z.ZodType;
  in?: z.ZodType;
  out?: z.ZodType;
  element?: z.ZodType;
  shape?: Record<string, z.ZodType>;
  options?: z.ZodType[];
  values?: unknown[];
};

// The container schemas that never match a path parameter, which @koa/router always sets as a string.
const PARAMS_CONTAINER_KINDS: Record<string, string> = {
  array: 'an array',
  tuple: 'an array',
  object: 'an object',
  record: 'an object',
  map: 'a map',
  set: 'a set',
};

const WRAPPER_TYPES = new Set([
  'optional',
  'nullable',
  'default',
  'prefault',
  'readonly',
  'catch',
  'nonoptional',
]);

/**
 * Returns why a schema can never parse the string values of a request correctly, or `undefined`.
 * Walks wrappers, pipes, arrays, objects and unions (a union passes when one option passes). In
 * `params`, an array, object, record, tuple, map or set schema fails: a path parameter is a string.
 *
 * `ancestors` holds the schemas on the path from the root: a schema that is already on it is a cycle,
 * such as a recursive schema written with getters, and the walk stops there. A schema reached again
 * through another branch, such as two union options that share it, is checked again.
 *
 * `z.lazy`, records, tuples and intersections are not walked.
 */
const findStringIssue = (
  schema: z.ZodType,
  part: InputPart,
  ancestors = new Set<z.ZodType>()
): string | undefined => {
  if (ancestors.has(schema)) {
    return undefined;
  }

  ancestors.add(schema);
  const issue = findStringIssueIn(schema, part, ancestors);
  ancestors.delete(schema);

  return issue;
};

const findStringIssueIn = (
  schema: z.ZodType,
  part: InputPart,
  ancestors: Set<z.ZodType>
): string | undefined => {
  const def = schema._zod.def as unknown as SchemaDef;

  if (WRAPPER_TYPES.has(def.type) && def.innerType !== undefined) {
    return findStringIssue(def.innerType, part, ancestors);
  }

  const containerKind = part === 'params' ? PARAMS_CONTAINER_KINDS[def.type] : undefined;

  if (containerKind !== undefined) {
    return `params values are strings, so ${containerKind} schema never matches. Use a string schema, such as z.string() or z.coerce.number().`;
  }

  switch (def.type) {
    case 'pipe':
      return def.in === undefined ? undefined : findStringIssue(def.in, part, ancestors);
    case 'array':
      return def.element === undefined ? undefined : findStringIssue(def.element, part, ancestors);
    case 'object':
      for (const value of Object.values(def.shape ?? {})) {
        const issue = findStringIssue(value, part, ancestors);

        if (issue !== undefined) {
          return issue;
        }
      }

      return undefined;
    case 'union': {
      const issues = (def.options ?? []).map((option) => findStringIssue(option, part, ancestors));

      return issues.every((issue) => issue !== undefined) ? issues[0] : undefined;
    }
    case 'boolean':
      return def.coerce === true
        ? `z.coerce.boolean() turns 'false' into true. Use z.stringbool() instead.`
        : `${part} values are strings, so z.boolean() fails on every value. Use z.stringbool() instead.`;
    case 'number':
      return def.coerce === true
        ? undefined
        : `${part} values are strings, so z.number() fails on every value. Use z.coerce.number() instead.`;
    case 'bigint':
      return `${part} values are strings, and a bigint cannot be documented in OpenAPI. Use a string schema, such as z.string().regex(/^-?\\d+$/), and convert the value in the handler.`;
    case 'date':
      return `${part} values are strings, and z.${def.coerce === true ? 'coerce.' : ''}date() cannot be documented in OpenAPI. Use z.iso.date() or z.iso.datetime() instead.`;
    case 'literal':
      return (def.values ?? []).some((value) => typeof value === 'string')
        ? undefined
        : `${part} values are strings, so a non-string z.literal() never matches.`;
    default:
      return undefined;
  }
};

/**
 * Whether a schema holds a `z.file()`. koa-body puts uploaded files on `ctx.request.files`, so the
 * parser, which reads `ctx.request.body`, never receives one. Walks like `findStringIssue`.
 */
const containsFile = (schema: z.ZodType, visited = new Set<z.ZodType>()): boolean => {
  if (visited.has(schema)) {
    return false;
  }

  visited.add(schema);

  const def = schema._zod.def as unknown as SchemaDef;

  if (def.type === 'file') {
    return true;
  }

  const children = [
    def.innerType,
    def.in,
    def.out,
    def.element,
    ...Object.values(def.shape ?? {}),
    ...(def.options ?? []),
  ];

  return children.some((child) => child !== undefined && containsFile(child, visited));
};

/**
 * The media type a body schema key stands for, without parameters and in lower case. Throws for keys
 * that cannot match exactly.
 */
const toMediaType = (key: string) => {
  const mediaType = key.split(';')[0].trim().toLowerCase();

  if (mediaType.includes('*') || mediaType.startsWith('+') || mediaType.includes('/') === false) {
    throw new TypeError(
      `request.body: "${key}" is not an exact media type. Use one such as application/json.`
    );
  }

  return mediaType;
};

/**
 * Throws when the `request` of a route cannot be parsed or documented as declared:
 *
 * - a `params`, `query` or form body schema that can never accept the strings a request carries,
 *   such as `z.number()` or `z.coerce.boolean()`, or an array or object schema in `params`;
 * - a part that is not a record of zod 4 schemas, such as a `z.object()` in place of `params`, or a
 *   zod 3 schema;
 * - a body media type that cannot match a request exactly, such as `application/*`, or that is not
 *   written as the media type alone, such as `application/json; charset=utf-8`. A request matches its
 *   media type without parameters, and `addInputParams` merges its params into the
 *   `application/json` key only;
 * - a body media type that the `strapi::body` middleware does not parse, such as `application/xml`;
 * - a `z.file()`: koa-body puts uploaded files on `ctx.request.files`, not in the body;
 * - a schema that cannot be converted to the JSON Schema of the OpenAPI document, such as
 *   `.transform()`. One such schema fails the generation of the whole document.
 */
export const assertRouteRequest = (request: Core.RouteRequest) => {
  const check = (location: string, part: InputPart, schema: z.ZodType, strings: boolean) => {
    if (containsFile(schema)) {
      throw new TypeError(
        `${location}: koa-body puts uploaded files on ctx.request.files, not in the body, so z.file() never matches. Read the files from ctx.request.files in the handler.`
      );
    }

    const issue = strings === true ? findStringIssue(schema, part) : undefined;

    if (issue !== undefined) {
      throw new TypeError(`${location}: ${issue}`);
    }

    try {
      z.toJSONSchema(schema, OPENAPI_SCHEMA_CONVERSION_OPTIONS);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new TypeError(`${location}: the schema cannot be documented in OpenAPI (${reason}).`);
    }
  };

  for (const part of ['params', 'query'] as const) {
    if (request[part] !== undefined && isPlainRecord(request[part]) === false) {
      throw new TypeError(
        `request.${part} must be a record of zod schemas, such as { id: z.coerce.number() }.`
      );
    }

    for (const [key, schema] of Object.entries(request[part] ?? {})) {
      if (isZodType(schema) === false) {
        throw new TypeError(`request.${part}.${key} must be a zod 4 schema.`);
      }

      check(`request.${part}.${key}`, part, schema, true);
    }
  }

  if (request.body !== undefined && isPlainRecord(request.body) === false) {
    throw new TypeError(
      "request.body must be a record of media types to zod schemas, such as { 'application/json': z.object({ ... }) }."
    );
  }

  for (const [key, schema] of Object.entries(request.body ?? {})) {
    const mediaType = toMediaType(key);

    if (mediaType !== key) {
      throw new TypeError(
        `request.body: write "${key}" as "${mediaType}". A request matches its media type without parameters.`
      );
    }

    if (isParsedMediaType(mediaType) === false) {
      throw new TypeError(
        `request.body: Strapi's body middleware does not parse "${mediaType}" requests, so the schema would never receive the body. Declare one of ${PARSED_MEDIA_TYPES.join(', ')} or text/*.`
      );
    }

    if (isZodType(schema) === false) {
      throw new TypeError(`request.body["${key}"] must be a zod 4 schema.`);
    }

    check(`request.body["${key}"]`, 'body', schema, FORM_MEDIA_TYPES.has(mediaType));
  }
};

/**
 * Throws when `params` declares a key that the route path has no `:name` parameter for: every
 * request would fail on it, and the OpenAPI document would list a parameter the path does not have.
 */
export const assertParamsInPath = (path: string, params: Core.RouteRequest['params']) => {
  const names = new Set([...path.matchAll(/:(\w+)/g)].map(([, name]) => name));

  for (const key of Object.keys(params ?? {})) {
    if (names.has(key) === false) {
      throw new TypeError(`request.params.${key}: the path ${path} has no :${key} parameter.`);
    }
  }
};

/**
 * Builds the function that parses a request with a route's `request` schemas. Expects a `request`
 * that `assertRouteRequest` accepts.
 *
 * - `params` and `query` are parsed as objects: unknown keys are stripped, and no value is coerced
 *   unless its schema coerces it (`z.coerce.number()`, `z.stringbool()`).
 * - The body schema is the one of the request media type, matched without parameters. A request
 *   without a body, or with an empty one, parses `undefined` with the first declared schema, so an
 *   optional body passes. A body of an undeclared media type answers 415.
 * - Runs asynchronous refinements. On failure, rejects with a `ValidationError` (400) whose
 *   `details.errors[].path` starts with the part.
 * - Reads `ctx.params`, `ctx.request.query` and `ctx.request.body`, so a policy context works too.
 *
 * The `strapi::body` middleware (koa-body) parses the bodies of POST, PUT and PATCH requests only,
 * unless its `parsedMethods` config adds other methods. On another method, a request that sends a
 * body reaches the schema as `{}`, and a request without a body as `undefined`.
 */
export const createValidatedInputParser = (request: Core.RouteRequest): Parser => {
  const shape: Record<string, z.ZodType> = {};

  for (const part of ['params', 'query'] as const) {
    const schemas = request[part];

    if (schemas !== undefined) {
      shape[part] = z.object(schemas);
    }
  }

  const bodySchemas = Object.entries(request.body ?? {});

  if (bodySchemas.length === 0) {
    const validate = validateZodSchemaAsync(z.object(shape));

    return async (ctx) => ({
      input: await validate({ params: { ...ctx.params }, query: ctx.request.query }),
      mediaType: undefined,
    });
  }

  const mediaTypes = bodySchemas.map(([mediaType]) => mediaType);
  const validators = new Map(
    bodySchemas.map(([mediaType, body]) => [
      mediaType,
      validateZodSchemaAsync(z.object({ ...shape, body })),
    ])
  );

  return async (ctx) => {
    // Koa's `is()` counts a `Content-Length: 0` request as having a body.
    const matched = ctx.request.length === 0 ? null : ctx.request.is(mediaTypes);
    const hasBody = matched !== null;
    const mediaType = hasBody ? matched : mediaTypes[0];
    const validate = typeof mediaType === 'string' ? validators.get(mediaType) : undefined;

    if (typeof mediaType !== 'string' || validate === undefined) {
      const message = `Request body must be sent as ${mediaTypes.join(' or ')}`;
      throw createError(415, message, {
        details: { errors: [{ path: ['body'], message, name: 'UnsupportedMediaTypeError' }] },
      });
    }

    const input = await validate({
      params: { ...ctx.params },
      query: ctx.request.query,
      body: hasBody ? ctx.request.body : undefined,
    });

    return { input, mediaType: hasBody ? mediaType : undefined };
  };
};
