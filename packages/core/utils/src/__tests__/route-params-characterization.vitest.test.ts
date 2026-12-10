import { describe, expect, test } from 'vitest';
import * as z from 'zod/v4';

import type { RouteLike } from '../content-api-route-params';
import { createAPISanitizers } from '../sanitize';
import { createAPIValidators } from '../validate';
import { articleModel, getModel } from './test-fixtures';

/**
 * Characterization of the content API sanitizers and validators for routes that are NOT made with
 * `factories.createRoute`: every route, input and mode below, with the outcome of each helper.
 *
 * The file snapshot was written with the helpers of develop, before `createRoute` existed. Other
 * routes must keep these outcomes byte for byte: do not update the snapshot to make a change pass.
 *
 * No schema here is asynchronous: develop parses these keys with `safeParse`, which throws for an
 * asynchronous refinement.
 */
const sanitizers = createAPISanitizers({ getModel });
const validators = createAPIValidators({ getModel });

const declaredQuery = {
  search: z.string().max(5).optional(),
  minRating: z.coerce.number().int().min(1).optional(),
  dryRun: z.stringbool().optional(),
  tags: z.array(z.string()).optional(),
  // A core key: the helpers leave it to the core sanitizers and validators.
  page: z.coerce.number().optional(),
};

const declaredBodyKeys = {
  clientMutationId: z.string().max(5).optional(),
  // Does not accept its own output.
  amount: z.string().regex(/^\d+$/).pipe(z.coerce.number<string>().int()).optional(),
  urgent: z.stringbool().optional(),
  meta: z.object({ a: z.number() }).optional(),
};

const routeWithoutRequest = {
  method: 'GET',
  path: '/articles',
  handler: 'api::article.article.find',
  info: { type: 'content-api' },
};

const coreLikeRoute = {
  ...routeWithoutRequest,
  request: {
    query: { fields: z.unknown(), filters: z.unknown(), sort: z.unknown(), populate: z.unknown() },
    body: { 'application/json': z.object({ data: z.object({ title: z.string() }) }) },
  },
};

const routeWithDeclaredKeys = {
  ...routeWithoutRequest,
  request: {
    query: declaredQuery,
    body: { 'application/json': z.object({ data: z.object({}), ...declaredBodyKeys }) },
  },
};

const routeWithFlatBody = {
  ...routeWithoutRequest,
  request: {
    body: { 'application/json': z.object({ title: z.string(), ...declaredBodyKeys }) },
  },
};

const routeWithArrayBody = {
  ...routeWithoutRequest,
  request: { body: { 'application/json': z.array(z.object({ id: z.number() })) } },
};

const routeWithFormBody = {
  ...routeWithoutRequest,
  request: { body: { 'multipart/form-data': z.object({ clientMutationId: z.string() }) } },
};

// As `compose-endpoint` builds `ctx.state.route` for each request.
const requestTimeCopy = { ...routeWithDeclaredKeys, config: {} };

const routes: Record<string, (RouteLike & { method?: string }) | undefined> = {
  'no route': undefined,
  'a route without request': routeWithoutRequest,
  'a core-like route': coreLikeRoute,
  'a route with declared keys': routeWithDeclaredKeys,
  'a route with a flat JSON body': routeWithFlatBody,
  'a route with an array JSON body': routeWithArrayBody,
  'a route with a form body only': routeWithFormBody,
  'the request-time copy of a route': requestTimeCopy,
};

const queries: Record<string, Record<string, unknown>> = {
  'an empty query': {},
  'core keys': {
    filters: { title: { $eq: 'a' } },
    sort: 'title:asc',
    fields: ['title'],
    populate: '*',
    page: '2',
    pagination: { page: 1 },
  },
  'valid declared keys': { search: 'shoes', minRating: '3', dryRun: 'false', tags: ['a', 'b'] },
  'invalid declared keys': {
    search: 'a value that is too long',
    minRating: 'abc',
    dryRun: 'maybe',
    tags: 'a',
  },
  'declared keys already parsed': { minRating: 3, dryRun: false },
  'an unknown key': { other: 'x', search: 'ok' },
  'invalid core keys': { filters: { unknownAttribute: 1 }, sort: 'unknownAttribute' },
  'null and empty values': { search: null, minRating: '', sort: '' },
};

const inputs: Record<string, unknown> = {
  'an entity': { title: 't' },
  'an entity with id and documentId': { id: 1, documentId: 'x', title: 't' },
  'an entity with an unknown key': { title: 't', other: 1 },
  'valid declared keys': {
    title: 't',
    clientMutationId: 'abc',
    amount: '5',
    urgent: 'true',
    meta: { a: 1 },
  },
  'invalid declared keys': {
    title: 't',
    clientMutationId: 'too long',
    amount: 'x',
    urgent: 'maybe',
    meta: { a: 'x' },
  },
  'declared keys already parsed': { title: 't', amount: 5, urgent: true },
  'a data key': { title: 't', data: { x: 1 } },
  'an array of entities': [
    { title: 'a', amount: '5' },
    { title: 'b', amount: 'x' },
  ],
  'a string': 'text',
  null: null,
};

const modes = [undefined, false, true];

type Outcome = { resolved: unknown } | { rejected: unknown };

const settle = async (run: () => Promise<unknown>): Promise<Outcome> => {
  try {
    const value = await run();

    // `undefined` is not JSON.
    return { resolved: value === undefined ? '<undefined>' : value };
  } catch (error) {
    if (error instanceof Error) {
      const { name, message } = error;
      const details = 'details' in error ? error.details : undefined;

      return { rejected: { name, message, details } };
    }

    return { rejected: String(error) };
  }
};

const characterize = async () => {
  const outcomes: Record<string, unknown> = {};

  for (const [routeName, route] of Object.entries(routes)) {
    for (const strictParams of modes) {
      const options = strictParams === undefined ? { route } : { route, strictParams };
      const mode = `strictParams=${String(strictParams)}`;

      for (const [queryName, query] of Object.entries(queries)) {
        const sanitized = structuredClone(query);
        const validated = structuredClone(query);

        outcomes[`sanitize.query | ${routeName} | ${mode} | ${queryName}`] = {
          outcome: await settle(() => sanitizers.query(sanitized, articleModel, options)),
          // The value the caller passed, after the call.
          passed: sanitized,
        };
        outcomes[`validate.query | ${routeName} | ${mode} | ${queryName}`] = {
          outcome: await settle(() => validators.query(validated, articleModel, options)),
          passed: validated,
        };
      }

      for (const [inputName, input] of Object.entries(inputs)) {
        const sanitized = structuredClone(input);
        const validated = structuredClone(input);

        outcomes[`sanitize.input | ${routeName} | ${mode} | ${inputName}`] = {
          outcome: await settle(async () => sanitizers.input(sanitized, articleModel, options)),
          passed: sanitized,
        };
        outcomes[`validate.input | ${routeName} | ${mode} | ${inputName}`] = {
          outcome: await settle(() => validators.input(validated, articleModel, options)),
          passed: validated,
        };
      }
    }
  }

  return JSON.stringify(outcomes, null, 1);
};

describe('content API helpers on routes not made with createRoute', () => {
  test('give the outcomes of the baseline', async () => {
    const outcomes = await characterize();

    // 8 routes, 3 modes, 8 queries and 10 inputs, 2 helpers each.
    expect(Object.keys(JSON.parse(outcomes))).toHaveLength(8 * 3 * (8 + 10) * 2);

    // `.txt`: Prettier does not format it, so the comparison stays byte for byte.
    await expect(outcomes).toMatchFileSnapshot(
      './__snapshots__/route-params-characterization.outcomes.txt'
    );
  });
});
