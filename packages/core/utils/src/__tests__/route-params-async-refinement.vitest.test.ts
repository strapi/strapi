import { describe, expect, test } from 'vitest';
import * as z from 'zod/v4';

import { ValidationError } from '../errors';
import { createAPISanitizers } from '../sanitize';
import { createAPIValidators } from '../validate';

/**
 * The content API helpers parse the route's extra query keys and root body keys. A key with an
 * asynchronous refinement must parse like any other, not throw a zod error that answers 500.
 *
 * This holds for every route, also one not created with `factories.createRoute`, such as the route
 * below, and for the params that `addQueryParams` and `addInputParams` add. Before, the helpers
 * parsed synchronously, and zod threw "Encountered Promise during synchronous parse".
 */
const model = {
  uid: 'api::coupon.coupon',
  kind: 'collectionType',
  modelType: 'contentType',
  modelName: 'coupon',
  info: { singularName: 'coupon', pluralName: 'coupons', displayName: 'Coupon' },
  options: {},
  attributes: { title: { type: 'string' } },
} as any;

const code = z.string().refine(async (value) => value !== 'taken', 'Code already used');

const route = {
  method: 'POST',
  path: '/coupons',
  handler: 'api::coupon.coupon.create',
  info: { type: 'content-api' },
  request: {
    query: { code: code.optional() },
    body: { 'application/json': z.object({ data: z.object({}), code: code.optional() }) },
  },
} as any;

const validators = createAPIValidators({ getModel: () => model });
const sanitizers = createAPISanitizers({ getModel: () => model });

describe('a route param with an asynchronous refinement', () => {
  test('validateQuery accepts a valid value and rejects an invalid one', async () => {
    const options = { route, strictParams: true };

    await expect(validators.query({ code: 'free' }, model, options)).resolves.toBeUndefined();
    await expect(validators.query({ code: 'taken' }, model, options)).rejects.toThrow(
      ValidationError
    );
  });

  test('sanitizeQuery keeps a valid value and drops an invalid one', async () => {
    await expect(sanitizers.query({ code: 'free' }, model, { route })).resolves.toEqual({
      code: 'free',
    });
    await expect(sanitizers.query({ code: 'taken' }, model, { route })).resolves.toEqual({});
  });

  test('validateInput accepts a valid value and rejects an invalid one', async () => {
    await expect(
      validators.input({ title: 't', code: 'free' }, model, { route })
    ).resolves.toBeUndefined();
    await expect(validators.input({ title: 't', code: 'taken' }, model, { route })).rejects.toThrow(
      ValidationError
    );
  });

  test('sanitizeInput keeps a valid value and drops an invalid one', async () => {
    await expect(sanitizers.input({ title: 't', code: 'free' }, model, { route })).resolves.toEqual(
      {
        title: 't',
        code: 'free',
      }
    );
    await expect(
      sanitizers.input({ title: 't', code: 'taken' }, model, { route })
    ).resolves.toEqual({ title: 't' });
  });
});

describe('a route param schema without safeParseAsync', () => {
  // A duck-typed or mocked schema, which the helpers accepted before they parsed asynchronously.
  const legacy = {
    parse: (value: unknown) => z.string().parse(value),
    safeParse: (value: unknown) => z.string().safeParse(value),
  };
  const legacyRoute = {
    ...route,
    request: {
      query: { code: legacy },
      body: { 'application/json': { shape: { data: z.object({}), code: legacy } } },
    },
  } as any;

  test('the query helpers parse it synchronously', async () => {
    await expect(
      validators.query({ code: 'free' }, model, { route: legacyRoute, strictParams: true })
    ).resolves.toBeUndefined();
    await expect(
      sanitizers.query({ code: 'free' }, model, { route: legacyRoute })
    ).resolves.toEqual({ code: 'free' });
  });

  test('the input helpers parse it synchronously', async () => {
    await expect(
      validators.input({ title: 't', code: 'free' }, model, { route: legacyRoute })
    ).resolves.toBeUndefined();
    await expect(
      sanitizers.input({ title: 't', code: 'free' }, model, { route: legacyRoute })
    ).resolves.toEqual({ title: 't', code: 'free' });
  });
});
