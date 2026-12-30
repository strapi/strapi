import { describe, expect, test } from 'vitest';
import * as z from 'zod/v4';

import { markRequestAsParsed } from '../content-api-route-params';
import { ValidationError } from '../errors';
import { createAPISanitizers } from '../sanitize';
import { createAPIValidators } from '../validate';
import { articleModel, getModel } from './test-fixtures';

/**
 * A route created with `factories.createRoute` parses the request with the schemas it declares,
 * then marks the route of the request. The helpers must not parse the declared keys again: the
 * values are the output of the schemas, which `amount` and `dryRun` do not accept.
 */
const sanitizers = createAPISanitizers({ getModel });
const validators = createAPIValidators({ getModel });

const declared = {
  query: { dryRun: z.stringbool().optional() },
  body: {
    'application/json': z.object({
      title: z.string(),
      amount: z.string().regex(/^\d+$/).pipe(z.coerce.number<string>().int()),
    }),
  },
};

// As registration merges the params of `addQueryParams` and `addInputParams` into the route.
const registered = {
  query: { ...declared.query, search: z.string().max(5).optional() },
  body: {
    'application/json': z.object({
      ...declared.body['application/json'].shape,
      clientMutationId: z.string().max(5).optional(),
    }),
  },
};

// As `compose-endpoint` builds `ctx.state.route` for each request.
const requestRoute = () => ({ method: 'POST', path: '/orders', request: registered, config: {} });

const parsedRoute = () => {
  const route = requestRoute();

  markRequestAsParsed(route, declared);

  return route;
};

describe('after a route parsed the request', () => {
  test('sanitizeInput keeps the parsed keys as they are', async () => {
    const input = { title: 't', amount: 5 };

    await expect(sanitizers.input(input, articleModel, { route: parsedRoute() })).resolves.toEqual(
      input
    );
    await expect(
      sanitizers.input(input, articleModel, { route: parsedRoute(), strictParams: true })
    ).resolves.toEqual(input);
  });

  test('validateInput accepts the parsed keys', async () => {
    await expect(
      validators.input({ title: 't', amount: 5 }, articleModel, { route: parsedRoute() })
    ).resolves.toBeUndefined();
  });

  test('sanitizeQuery keeps the parsed keys as they are', async () => {
    await expect(
      sanitizers.query({ dryRun: false }, articleModel, { route: parsedRoute() })
    ).resolves.toEqual({ dryRun: false });
    await expect(
      sanitizers.query({ dryRun: false }, articleModel, {
        route: parsedRoute(),
        strictParams: true,
      })
    ).resolves.toEqual({ dryRun: false });
  });

  test('validateQuery accepts the parsed keys', async () => {
    await expect(
      validators.query({ dryRun: false }, articleModel, {
        route: parsedRoute(),
        strictParams: true,
      })
    ).resolves.toBeUndefined();
  });

  test('the helpers still parse the keys that registration added', async () => {
    const options = { route: parsedRoute(), strictParams: true };

    await expect(
      sanitizers.query({ dryRun: false, search: 'too long' }, articleModel, options)
    ).resolves.toEqual({ dryRun: false });
    await expect(
      validators.query({ dryRun: false, search: 'too long' }, articleModel, options)
    ).rejects.toThrow(ValidationError);
    await expect(
      sanitizers.input(
        { title: 't', amount: 5, clientMutationId: 'too long' },
        articleModel,
        options
      )
    ).resolves.toEqual({ title: 't', amount: 5 });
    await expect(
      validators.input(
        { title: 't', amount: 5, clientMutationId: 'too long' },
        articleModel,
        options
      )
    ).rejects.toThrow(ValidationError);
  });

  test('the helpers still reject and remove unknown keys', async () => {
    const options = { route: parsedRoute(), strictParams: true };

    await expect(
      validators.query({ dryRun: false, other: 'x' }, articleModel, options)
    ).rejects.toThrow('Invalid key other');
    await expect(
      sanitizers.query({ dryRun: false, other: 'x' }, articleModel, options)
    ).resolves.toEqual({ dryRun: false });
    await expect(
      validators.input({ title: 't', amount: 5, other: 'x' }, articleModel, options)
    ).rejects.toThrow('Invalid key other');
  });

  test('a copy of the route keeps the mark, and listings do not show it', async () => {
    const route = parsedRoute();
    const copy = { ...route };

    await expect(
      sanitizers.query({ dryRun: false }, articleModel, { route: copy })
    ).resolves.toEqual({ dryRun: false });
    expect(Object.keys(route)).toEqual(['method', 'path', 'request', 'config']);
    expect(JSON.stringify({ ...route, request: undefined })).toBe(
      '{"method":"POST","path":"/orders","config":{}}'
    );
  });

  test('the record covers the request, not a value', async () => {
    // An object the action builds itself, with a value that the declared schema rejects.
    const input = { title: 't', amount: 'five' };

    await expect(sanitizers.input(input, articleModel, { route: parsedRoute() })).resolves.toEqual(
      input
    );
    await expect(
      validators.input(input, articleModel, { route: parsedRoute() })
    ).resolves.toBeUndefined();
  });
});

describe('after a route parsed a JSON body schema wrapped in .optional(), .nullable() or .default()', () => {
  const object = declared.body['application/json'];
  // `amount` is not an attribute of the content type: only the route declares it.
  const input = { title: 't', amount: 5 };

  test.each([
    ['optional', object.optional()],
    ['nullable', object.nullable()],
    ['default', object.default({ title: 'untitled', amount: 0 })],
    ['optional and nullable', object.optional().nullable()],
  ])('the helpers accept its keys, and still reject an undeclared key (%s)', async (_, schema) => {
    const request = { body: { 'application/json': schema } };
    // As registration keeps the wrapped schema of a route that `addInputParams` does not extend.
    const route = { method: 'POST', path: '/orders', request, config: {} };
    markRequestAsParsed(route, request);
    const options = { route, strictParams: true };

    await expect(sanitizers.input({ ...input }, articleModel, options)).resolves.toEqual(input);
    await expect(validators.input({ ...input }, articleModel, options)).resolves.toBeUndefined();
    await expect(
      sanitizers.input({ ...input, other: 'x' }, articleModel, options)
    ).resolves.toEqual(input);
    await expect(validators.input({ ...input, other: 'x' }, articleModel, options)).rejects.toThrow(
      'Invalid key other'
    );
  });

  test('without the record, the helpers do not see through the wrapper, as on any route', async () => {
    const route = {
      method: 'POST',
      path: '/orders',
      request: { body: { 'application/json': object.optional() } },
      config: {},
    };
    const options = { route, strictParams: true };

    await expect(sanitizers.input({ ...input }, articleModel, options)).resolves.toEqual({
      title: 't',
    });
    await expect(validators.input({ ...input }, articleModel, options)).rejects.toThrow(
      'Invalid key amount'
    );
  });
});

describe('after a route parsed a request whose body the JSON schema did not parse', () => {
  test('the helpers parse the JSON body keys again, and keep the parsed query keys', async () => {
    const route = requestRoute();
    markRequestAsParsed(route, { query: declared.query });

    await expect(
      sanitizers.input({ title: 't', amount: 5 }, articleModel, { route })
    ).resolves.toEqual({ title: 't' });
    await expect(
      validators.input({ title: 't', amount: 5 }, articleModel, { route })
    ).rejects.toThrow(ValidationError);
    await expect(sanitizers.query({ dryRun: false }, articleModel, { route })).resolves.toEqual({
      dryRun: false,
    });
  });
});

describe('on a route that did not parse the request', () => {
  test('the helpers parse the declared keys, as they do on any route', async () => {
    const route = requestRoute();

    await expect(
      sanitizers.input({ title: 't', amount: 5 }, articleModel, { route })
    ).resolves.toEqual({ title: 't' });
    await expect(
      validators.input({ title: 't', amount: 5 }, articleModel, { route })
    ).rejects.toThrow(ValidationError);
    await expect(sanitizers.query({ dryRun: false }, articleModel, { route })).resolves.toEqual({});
    await expect(
      validators.query({ dryRun: false }, articleModel, { route, strictParams: true })
    ).rejects.toThrow(ValidationError);
  });
});
