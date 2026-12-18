import { errors, z } from '@strapi/utils';
import { describe, expect, test } from 'vitest';

import {
  assertParamsInPath,
  assertRouteRequest,
  createValidatedInputParser,
} from '../validated-input';

type FakeRequest = {
  params?: Record<string, string>;
  query?: unknown;
  body?: unknown;
  contentType?: string | null;
};

/**
 * `contentType` is the request `Content-Type` header, null when the request has no body. `is()`
 * behaves as Koa's for exact media types: it ignores the header parameters and returns the matched
 * type, false for another type, null without a body. The query is on `request` only, as in a policy
 * context, which does not copy the `query` getter of the Koa context. Real requests are in
 * create-route.vitest.test.ts.
 */
const createContext = ({ params = {}, query = {}, body, contentType = null }: FakeRequest) => ({
  params,
  request: {
    query,
    body,
    is(types: string[]) {
      if (contentType === null) {
        return null;
      }

      const mediaType = contentType.split(';')[0].trim();

      return types.includes(mediaType) ? mediaType : false;
    },
  },
});

const getError = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return error as Error & { status?: number; details?: unknown };
  }

  throw new Error('Expected an error');
};

describe('assertRouteRequest', () => {
  test.each([
    ['z.number()', z.number(), 'Use z.coerce.number() instead'],
    ['z.number().optional()', z.number().optional(), 'Use z.coerce.number() instead'],
    ['z.bigint()', z.bigint(), 'Use a string schema, such as z.string().regex(/^-?\\d+$/)'],
    ['z.coerce.bigint()', z.coerce.bigint(), 'a bigint cannot be documented in OpenAPI'],
    ['z.boolean()', z.boolean(), 'Use z.stringbool() instead'],
    ['z.coerce.boolean()', z.coerce.boolean(), `turns 'false' into true`],
    ['z.coerce.boolean().default(false)', z.coerce.boolean().default(false), 'z.stringbool()'],
    ['z.date()', z.date(), 'Use z.iso.date() or z.iso.datetime() instead'],
    ['z.literal(1)', z.literal(1), 'non-string z.literal()'],
    ['z.array(z.number())', z.array(z.number()), 'Use z.coerce.number() instead'],
    [
      'a nested z.number()',
      z.object({ page: z.number(), withCount: z.stringbool() }).optional(),
      'Use z.coerce.number() instead',
    ],
  ])('rejects %s in params and query', (_, schema, message) => {
    expect(() => assertRouteRequest({ query: { value: schema } })).toThrow(message);
    expect(() => assertRouteRequest({ params: { value: schema } })).toThrow('request.params.value');
  });

  test.each([
    ['z.coerce.number()', z.coerce.number()],
    ['z.stringbool()', z.stringbool()],
    ['z.enum()', z.enum(['a', 'b'])],
    ['z.literal()', z.literal('all')],
    ['z.union()', z.union([z.literal('all'), z.number()])],
    ['z.array(z.coerce.number())', z.array(z.coerce.number())],
    ['a pipe from a string', z.string().trim().min(1).pipe(z.coerce.number().int())],
    ['z.iso.datetime()', z.iso.datetime()],
  ])('accepts %s in params and query', (_, schema) => {
    expect(() => assertRouteRequest({ query: { value: schema } })).not.toThrow();
  });

  test.each([
    ['z.array()', z.array(z.coerce.number()), 'an array'],
    ['z.object()', z.object({ id: z.string() }), 'an object'],
    ['z.record()', z.record(z.string(), z.string()), 'an object'],
    ['z.tuple()', z.tuple([z.string()]), 'an array'],
    ['an optional z.array()', z.array(z.string()).optional(), 'an array'],
    ['a z.array() in every union option', z.union([z.array(z.string()), z.object({})]), 'an array'],
  ])(
    'rejects %s in params, which are always strings, and accepts it in query',
    (_, schema, kind) => {
      expect(() => assertRouteRequest({ params: { id: schema } })).toThrow(
        `request.params.id: params values are strings, so ${kind} schema never matches. Use a string schema, such as z.string() or z.coerce.number().`
      );
      expect(() => assertRouteRequest({ query: { id: schema } })).not.toThrow();
    }
  );

  test('accepts a union in params when one option accepts a string', () => {
    expect(() =>
      assertRouteRequest({ params: { id: z.union([z.array(z.string()), z.string()]) } })
    ).not.toThrow();
  });

  test('checks form bodies like query values, and JSON bodies only for OpenAPI', () => {
    const body = z.object({ amount: z.number() });

    expect(() => assertRouteRequest({ body: { 'multipart/form-data': body } })).toThrow(
      'request.body["multipart/form-data"]: body values are strings'
    );
    expect(() => assertRouteRequest({ body: { 'application/json': body } })).not.toThrow();
  });

  test('rejects a schema that OpenAPI cannot document', () => {
    expect(() =>
      assertRouteRequest({
        body: { 'application/json': z.object({ amount: z.string().transform(Number) }) },
      })
    ).toThrow('request.body["application/json"]: the schema cannot be documented in OpenAPI');
  });

  test.each(['application/*', '+json', 'json'])('rejects the media type %s', (mediaType) => {
    expect(() => assertRouteRequest({ body: { [mediaType]: z.object({}) } })).toThrow(
      'is not an exact media type'
    );
  });

  test.each([
    ['application/json; charset=utf-8', 'application/json'],
    ['Application/JSON', 'application/json'],
    [' text/plain', 'text/plain'],
  ])('rejects the media type %j, to be written %j', (key, mediaType) => {
    expect(() => assertRouteRequest({ body: { [key]: z.string() } })).toThrow(
      `request.body: write "${key}" as "${mediaType}". A request matches its media type without parameters.`
    );
  });
  test.each([
    'application/json',
    'application/vnd.api+json',
    'application/x-www-form-urlencoded',
    'multipart/form-data',
    'text/plain',
    'text/csv',
  ])('accepts the media type %s, which the body middleware parses', (mediaType) => {
    expect(() => assertRouteRequest({ body: { [mediaType]: z.string() } })).not.toThrow();
  });

  test.each(['application/xml', 'application/merge-patch+json', 'image/png'])(
    'rejects the media type %s, which the body middleware does not parse',
    (mediaType) => {
      expect(() => assertRouteRequest({ body: { [mediaType]: z.object({}) } })).toThrow(
        `request.body: Strapi's body middleware does not parse "${mediaType}"`
      );
    }
  );

  test('rejects a value that is not a zod 4 schema', () => {
    // A zod 3 schema has no `_zod`.
    const zod3Like = { _def: { typeName: 'ZodString' } };

    expect(() => assertRouteRequest({ query: { page: zod3Like as never } })).toThrow(
      'request.query.page must be a zod 4 schema'
    );
    expect(() => assertRouteRequest({ body: { 'application/json': zod3Like as never } })).toThrow(
      'request.body["application/json"] must be a zod 4 schema'
    );
  });

  test('rejects a zod schema in place of the record of a part', () => {
    expect(() =>
      assertRouteRequest({ params: z.object({ id: z.coerce.number() }) as never })
    ).toThrow('request.params must be a record of zod schemas, such as { id: z.coerce.number() }');
    expect(() => assertRouteRequest({ body: z.object({ a: z.string() }) as never })).toThrow(
      "request.body must be a record of media types to zod schemas, such as { 'application/json': z.object({ ... }) }"
    );
  });

  test.each([
    ['a multipart body', { 'multipart/form-data': z.object({ file: z.file() }) }],
    [
      'a nested optional list',
      { 'multipart/form-data': z.object({ files: z.array(z.file()).optional() }) },
    ],
    ['a JSON body', { 'application/json': z.object({ file: z.file() }) }],
  ])('rejects z.file() in %s, since files are not in the body', (_, body) => {
    expect(() => assertRouteRequest({ body })).toThrow(
      'koa-body puts uploaded files on ctx.request.files, not in the body, so z.file() never matches'
    );
  });

  test.each([
    ['params', 'null', null],
    ['params', 'an array', [z.string()]],
    ['query', 'a string', 'page'],
    ['query', 'a number', 5],
  ])('rejects %s that is %s, not a record', (part, _, value) => {
    expect(() => assertRouteRequest({ [part]: value } as never)).toThrow(
      `request.${part} must be a record of zod schemas, such as { id: z.coerce.number() }`
    );
  });

  test.each([
    ['null', null],
    ['an array', []],
    ['a string', 'application/json'],
  ])('rejects a body that is %s, not a record', (_, body) => {
    expect(() => assertRouteRequest({ body } as never)).toThrow(
      "request.body must be a record of media types to zod schemas, such as { 'application/json': z.object({ ... }) }"
    );
  });

  test('checks every option of a union, even when options share a schema', () => {
    const page = z.number();

    expect(() => assertRouteRequest({ query: { page: z.union([page, page]) } })).toThrow(
      'Use z.coerce.number() instead'
    );
    expect(() =>
      assertRouteRequest({
        query: { range: z.union([z.object({ from: page }), z.object({ to: page })]) },
      })
    ).toThrow('Use z.coerce.number() instead');
  });

  test('accepts a recursive schema written with getters', () => {
    const Filter = z.object({
      name: z.string().optional(),
      get and() {
        return z.array(Filter).optional();
      },
    });

    expect(() => assertRouteRequest({ query: { filters: Filter.optional() } })).not.toThrow();
    expect(() =>
      assertRouteRequest({ body: { 'application/x-www-form-urlencoded': Filter } })
    ).not.toThrow();
  });
});

describe('assertParamsInPath', () => {
  test('accepts params that the path declares', () => {
    expect(() =>
      assertParamsInPath('/orders/:orderId/items/:id', { orderId: z.string(), id: z.string() })
    ).not.toThrow();
    expect(() => assertParamsInPath('/orders', undefined)).not.toThrow();
  });

  test('rejects a param that the path does not declare', () => {
    expect(() => assertParamsInPath('/orders/:id', { orderId: z.string() })).toThrow(
      'request.params.orderId: the path /orders/:id has no :orderId parameter'
    );
  });
});

describe('createValidatedInputParser', () => {
  describe('params and query', () => {
    test('coerces only through the schema', async () => {
      const parse = createValidatedInputParser({
        params: { id: z.coerce.number().int(), slug: z.string() },
        query: { notify: z.stringbool(), page: z.coerce.number().default(1) },
      });

      const { input } = await parse(
        createContext({ params: { id: '7', slug: 'x' }, query: { notify: 'false' } })
      );

      expect(input).toEqual({ params: { id: 7, slug: 'x' }, query: { notify: false, page: 1 } });
    });

    test('strips unknown keys and leaves the raw values unchanged', async () => {
      const parse = createValidatedInputParser({ query: { page: z.coerce.number() } });
      const query = { page: '2', _: '1700000000', filters: { title: 'a' } };

      const { input } = await parse(createContext({ query }));

      expect(input).toEqual({ query: { page: 2 } });
      expect(query).toEqual({ page: '2', _: '1700000000', filters: { title: 'a' } });
    });

    test('parses nested qs objects', async () => {
      const parse = createValidatedInputParser({
        query: {
          pagination: z
            .object({ page: z.coerce.number(), withCount: z.stringbool().optional() })
            .optional(),
        },
      });

      const { input } = await parse(
        createContext({ query: { pagination: { page: '3', withCount: 'true' } } })
      );

      expect(input).toEqual({ query: { pagination: { page: 3, withCount: true } } });
    });

    test('rejects with every issue, prefixed by its part', async () => {
      const parse = createValidatedInputParser({
        params: { id: z.coerce.number().int() },
        query: { sort: z.enum(['asc', 'desc']) },
      });

      const error = await getError(() =>
        parse(createContext({ params: { id: 'abc' }, query: { sort: 'up' } }))
      );

      expect(error).toBeInstanceOf(errors.ValidationError);
      expect(error.details).toMatchObject({
        errors: [
          { path: ['params', 'id'], name: 'ValidationError' },
          { path: ['query', 'sort'], name: 'ValidationError' },
        ],
      });
    });
  });

  describe('body', () => {
    const parse = createValidatedInputParser({
      body: {
        'application/json': z.object({ amount: z.number() }),
        'multipart/form-data': z.object({ amount: z.coerce.number() }),
      },
    });

    test('uses the schema of the request media type, without its parameters', async () => {
      await expect(
        parse(
          createContext({ body: { amount: 5 }, contentType: 'application/json; charset=utf-8' })
        )
      ).resolves.toEqual({ input: { body: { amount: 5 } }, mediaType: 'application/json' });
      await expect(
        parse(createContext({ body: { amount: '5' }, contentType: 'multipart/form-data' }))
      ).resolves.toEqual({ input: { body: { amount: 5 } }, mediaType: 'multipart/form-data' });
    });

    test('rejects a body that does not match its schema', async () => {
      const error = await getError(() =>
        parse(createContext({ body: { amount: '5' }, contentType: 'application/json' }))
      );

      expect(error).toBeInstanceOf(errors.ValidationError);
      expect(error.details).toMatchObject({ errors: [{ path: ['body', 'amount'] }] });
    });

    test('answers 415 for an undeclared media type', async () => {
      const error = await getError(() =>
        parse(createContext({ body: 'x', contentType: 'text/plain' }))
      );

      expect(error.status).toBe(415);
      expect(error.message).toBe(
        'Request body must be sent as application/json or multipart/form-data'
      );
      expect(error.details).toMatchObject({ errors: [{ path: ['body'] }] });
    });

    test('parses a request without a body as an undefined body', async () => {
      const parseOptional = createValidatedInputParser({
        body: { 'application/json': z.object({ amount: z.number() }).optional() },
      });

      // No media type: no schema parsed a request body.
      await expect(parseOptional(createContext({ body: {} }))).resolves.toEqual({
        input: { body: undefined },
        mediaType: undefined,
      });

      const error = await getError(() => parse(createContext({ body: {} })));

      expect(error).toBeInstanceOf(errors.ValidationError);
      expect(error.details).toMatchObject({ errors: [{ path: ['body'] }] });
    });

    test('treats an empty body as no body', async () => {
      const ctx = createContext({ body: {}, contentType: 'text/plain' });
      const emptyCtx = { ...ctx, request: { ...ctx.request, length: 0 } };

      await expect(parse(ctx)).rejects.toThrow('Request body must be sent as');
      await expect(parse(emptyCtx)).rejects.toThrow(
        'Invalid input: expected object, received undefined'
      );
    });
  });

  test('runs asynchronous refinements, and rejects with a ValidationError', async () => {
    const parse = createValidatedInputParser({
      body: {
        'application/json': z.object({
          code: z.string().refine(async (code) => code !== 'taken', 'Code already used'),
        }),
      },
    });

    await expect(
      parse(createContext({ body: { code: 'free' }, contentType: 'application/json' }))
    ).resolves.toEqual({ input: { body: { code: 'free' } }, mediaType: 'application/json' });

    const error = await getError(() =>
      parse(createContext({ body: { code: 'taken' }, contentType: 'application/json' }))
    );

    expect(error).toBeInstanceOf(errors.ValidationError);
    expect(error.message).toBe('Code already used');
    expect(error.details).toMatchObject({ errors: [{ path: ['body', 'code'] }] });
  });

  test('returns only the declared parts', async () => {
    const parse = createValidatedInputParser({});

    await expect(parse(createContext({ params: { id: '1' }, query: { a: 'b' } }))).resolves.toEqual(
      { input: {}, mediaType: undefined }
    );
  });
});
