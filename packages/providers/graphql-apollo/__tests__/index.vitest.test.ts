import { describe, it, expect, vi } from 'vitest';
import {
  GraphQLError,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  type ValidationRule,
} from 'graphql';
import apolloProvider from '../src';

const createTestSchema = () =>
  new GraphQLSchema({
    query: new GraphQLObjectType({
      name: 'Query',
      fields: {
        hello: {
          type: GraphQLString,
          resolve: (_parent, _args, ctx: { state?: { user?: string } }) =>
            `hello ${ctx?.state?.user ?? 'world'}`,
        },
        boom: {
          type: GraphQLString,
          resolve() {
            throw new Error('sensitive db error');
          },
        },
      },
    }),
  });

describe('@strapi/provider-graphql-apollo', () => {
  it('executes GraphQL queries via Web Fetch Request/Response without Koa packages', async () => {
    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    expect(provider.isPlaygroundEnabled()).toBe(true);
    expect(provider.getCspDirectives?.()).toHaveProperty('frame-src');

    const request = new Request('http://localhost:1337/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ hello }' }),
    });

    const response = await provider.fetch(request, { state: { user: 'apollo5' } });
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json).toEqual({ data: { hello: 'hello apollo5' } });

    await provider.destroy?.();
  });

  it('returns HTTP 400 on malformed JSON bodies', async () => {
    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    const request = new Request('http://localhost:1337/graphql', {
      method: 'POST',
      headers: { 'content-type': 'Application/JSON' },
      body: '{ invalid json',
    });

    const response = await provider.fetch(request, { state: {} });
    expect(response.status).toBe(400);

    await provider.destroy?.();
  });

  it('invokes Strapi formatError and enforces validationRules', async () => {
    const formatError = vi.fn((formatted) => ({
      ...formatted,
      message: 'Sanitized Error',
      extensions: { code: 'STRAPI_TEST' },
    }));

    const rejectHello: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'hello') {
          ctx.reportError(new GraphQLError('Blocked by validation rule', { nodes: node }));
        }
      },
    });

    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [rejectHello],
      formatError,
      providerOptions: {},
    });

    expect(provider.isPlaygroundEnabled()).toBe(false);
    expect(provider.getCspDirectives?.()).toEqual({});

    const boomResponse = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ boom }' }),
      }),
      { state: {} }
    );
    const boomJson = (await boomResponse.json()) as {
      errors?: Array<{ message: string; extensions?: { code?: string } }>;
    };
    expect(formatError).toHaveBeenCalledTimes(1);
    expect(boomJson.errors?.[0]?.message).toBe('Sanitized Error');
    expect(boomJson.errors?.[0]?.extensions?.code).toBe('STRAPI_TEST');

    const blockedResponse = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ hello }' }),
      }),
      { state: {} }
    );
    const blockedJson = (await blockedResponse.json()) as { errors?: Array<{ message: string }> };
    expect(blockedJson.errors?.[0]?.message).toBe('Sanitized Error');

    await provider.destroy?.();
  });

  it('handles HEAD requests and empty POST bodies', async () => {
    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    const headResponse = await provider.fetch(
      new Request('http://localhost:1337/graphql', { method: 'HEAD' }),
      { state: {} }
    );
    expect([200, 204, 400, 405]).toContain(headResponse.status);

    const emptyPost = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }),
      { state: {} }
    );
    expect(emptyPost.status).toBe(400);

    await provider.destroy?.();
  });

  it('merges providerOptions.validationRules with Strapi validationRules', async () => {
    const rejectWorld: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'hello') {
          ctx.reportError(new GraphQLError('Blocked in providerOptions', { nodes: node }));
        }
      },
    });

    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: { validationRules: [rejectWorld] },
    });

    const response = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ hello }' }),
      }),
      { state: {} }
    );
    const json = (await response.json()) as { errors?: Array<{ message: string }> };
    expect(json.errors?.[0]?.message).toBe('Blocked in providerOptions');

    await provider.destroy?.();
  });
});
