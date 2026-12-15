import { describe, it, expect, vi } from 'vitest';
import {
  GraphQLError,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  type ValidationRule,
} from 'graphql';
import yogaProvider from '../src';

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

describe('@strapi/provider-graphql-yoga', () => {
  it('executes GraphQL queries via Web Fetch Request/Response with Strapi context and disables Yoga CORS by default', async () => {
    const provider = await yogaProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    expect(provider.isPlaygroundEnabled()).toBe(true);
    expect(provider.getCspDirectives?.()).toHaveProperty('script-src');

    const request = new Request('http://localhost:1337/graphql', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ query: '{ hello }' }),
    });

    const response = await provider.fetch(request, { state: { user: 'strapi' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    const json = await response.json();
    expect(json).toEqual({ data: { hello: 'hello strapi' } });
  });

  it('invokes Strapi formatError and preserves locations and path on plain GraphQLFormattedError', async () => {
    const formatError = vi.fn((formatted) => ({
      ...formatted,
      message: 'Sanitized Error',
      extensions: { code: 'STRAPI_TEST' },
    }));

    const provider = await yogaProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError,
      providerOptions: {},
    });

    expect(provider.isPlaygroundEnabled()).toBe(false);
    expect(provider.getCspDirectives?.()).toEqual({});

    const request = new Request('http://localhost:1337/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ boom }' }),
    });

    const response = await provider.fetch(request, { state: {} });
    const json = (await response.json()) as {
      errors?: Array<{
        message: string;
        path?: unknown[];
        locations?: unknown[];
        extensions?: { code?: string };
      }>;
    };
    expect(formatError).toHaveBeenCalledTimes(1);
    expect(json.errors?.[0]?.message).toBe('Sanitized Error');
    expect(json.errors?.[0]?.extensions?.code).toBe('STRAPI_TEST');
    expect(json.errors?.[0]?.path).toEqual(['boom']);
    expect(json.errors?.[0]?.locations).toEqual([{ line: 1, column: 3 }]);
  });

  it('enforces Strapi validationRules', async () => {
    const rejectAll: ValidationRule = (ctx) => ({
      Field(node) {
        ctx.reportError(new GraphQLError('Blocked by validation rule', { nodes: node }));
      },
    });

    const provider = await yogaProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [rejectAll],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    const request = new Request('http://localhost:1337/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ hello }' }),
    });

    const response = await provider.fetch(request, { state: {} });
    const json = (await response.json()) as { errors?: Array<{ message: string }> };
    expect(json.errors?.[0]?.message).toBe('Blocked by validation rule');
  });

  it('honors providerOptions.graphiql over landingPage for playground and CSP', async () => {
    const provider = await yogaProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: { graphiql: false },
    });

    expect(provider.isPlaygroundEnabled()).toBe(false);
    expect(provider.getCspDirectives?.()).toEqual({});
  });

  it('uses formatError output that is already a GraphQLError instance', async () => {
    const formatError = vi.fn((formatted, error) => {
      if (error instanceof GraphQLError) {
        return new GraphQLError('Wrapped', { nodes: error.nodes, path: formatted.path });
      }
      return formatted;
    });

    const provider = await yogaProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError,
      providerOptions: {},
    });

    const response = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ boom }' }),
      }),
      { state: {} }
    );
    const json = (await response.json()) as { errors?: Array<{ message: string }> };
    expect(json.errors?.[0]?.message).toBe('Wrapped');
  });
});
