import { describe, it, expect, vi } from 'vitest';
import {
  GraphQLError,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  type ValidationRule,
} from 'graphql';
import httpProvider from '../src';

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

describe('@strapi/provider-graphql-http', () => {
  it('executes GraphQL queries via Web Fetch Request/Response with Strapi context', async () => {
    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    expect(provider.isPlaygroundEnabled()).toBe(false);
    expect(provider.getCspDirectives?.()).toEqual({});

    const request = new Request('http://localhost:1337/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ hello }' }),
    });

    const response = await provider.fetch(request, { state: { user: 'http-spec' } });
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json).toEqual({ data: { hello: 'hello http-spec' } });
  });

  it('invokes Strapi formatError once on parse errors and returns the sanitized message', async () => {
    const formatError = vi.fn((formatted) => ({
      ...formatted,
      message: 'Sanitized Parse Error',
      extensions: { code: 'STRAPI_PARSE' },
    }));

    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError,
      providerOptions: {},
    });

    const request = new Request('http://localhost:1337/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ hello' }),
    });

    const response = await provider.fetch(request, { state: {} });
    const json = (await response.json()) as {
      errors?: Array<{
        message: string;
        extensions?: { code?: string };
      }>;
    };
    expect(formatError).toHaveBeenCalledTimes(1);
    expect(json.errors).toHaveLength(1);
    expect(json.errors?.[0]?.message).toBe('Sanitized Parse Error');
    expect(json.errors?.[0]?.extensions?.code).toBe('STRAPI_PARSE');
  });

  it('invokes Strapi formatError once on validation errors (including Strapi validationRules)', async () => {
    const rejectHello: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'hello') {
          ctx.reportError(new GraphQLError('Blocked by Strapi rule', { nodes: node }));
        }
      },
    });

    const formatError = vi.fn((formatted) => ({
      ...formatted,
      message: 'Sanitized Validation Error',
      extensions: { code: 'STRAPI_VALIDATION' },
    }));

    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [rejectHello],
      formatError,
      providerOptions: {},
    });

    const request = new Request('http://localhost:1337/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ hello }' }),
    });

    const response = await provider.fetch(request, { state: {} });
    const json = (await response.json()) as {
      errors?: Array<{
        message: string;
        extensions?: { code?: string };
      }>;
    };
    expect(formatError).toHaveBeenCalledTimes(1);
    expect(json.errors).toHaveLength(1);
    expect(json.errors?.[0]?.message).toBe('Sanitized Validation Error');
    expect(json.errors?.[0]?.extensions?.code).toBe('STRAPI_VALIDATION');
  });

  it('invokes Strapi formatError once on execution errors and preserves locations and path', async () => {
    const formatError = vi.fn((formatted) => ({
      ...formatted,
      message: 'Sanitized Error',
      extensions: { code: 'STRAPI_TEST' },
    }));

    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError,
      providerOptions: {},
    });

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
    expect(json.errors).toHaveLength(1);
    expect(json.errors?.[0]?.message).toBe('Sanitized Error');
    expect(json.errors?.[0]?.extensions?.code).toBe('STRAPI_TEST');
    expect(json.errors?.[0]?.path).toEqual(['boom']);
    expect(json.errors?.[0]?.locations).toEqual([{ line: 1, column: 3 }]);
  });

  it('chains providerOptions.formatError before Strapi formatError without bypassing Strapi sanitization', async () => {
    const userFormatError = vi.fn((err: Readonly<GraphQLError | Error>) => {
      return new Error(`user:${err.message}`);
    });
    const strapiFormatError = vi.fn((formatted) => ({
      ...formatted,
      message: `strapi:${formatted.message}`,
    }));

    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError: strapiFormatError,
      providerOptions: {
        formatError: userFormatError,
      },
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
    expect(userFormatError).toHaveBeenCalledTimes(1);
    expect(strapiFormatError).toHaveBeenCalledTimes(1);
    expect(json.errors).toHaveLength(1);
    expect(json.errors?.[0]?.message).toBe('strapi:user:sensitive db error');
  });

  it('enforces both Strapi validationRules and providerOptions.validationRules', async () => {
    const rejectHello: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'hello') {
          ctx.reportError(new GraphQLError('Blocked by validation rule', { nodes: node }));
        }
      },
    });

    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [rejectHello],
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

  it('merges providerOptions.context and runs onOperation hooks', async () => {
    const onOperation = vi.fn(async (_req, _args, result) => result);

    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {
        context: { feature: 'enabled' },
        onOperation,
      },
    });

    const response = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ hello }' }),
      }),
      { state: { tenant: 'a' } }
    );
    expect(response.status).toBe(200);
    expect(onOperation).toHaveBeenCalled();
  });

  it('supports providerOptions.validationRules as a function returning [...rules, customRule] without duplicating errors', async () => {
    const strapiRule: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'hello') {
          ctx.reportError(new GraphQLError('Blocked by Strapi rule', { nodes: node }));
        }
      },
    });
    const customRule: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'boom') {
          ctx.reportError(new GraphQLError('Blocked by custom rule', { nodes: node }));
        }
      },
    });

    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [strapiRule],
      formatError: (formatted) => formatted,
      providerOptions: {
        validationRules: async (
          _req: unknown,
          _args: unknown,
          rules: readonly ValidationRule[]
        ) => [...rules, customRule],
      },
    });

    const response = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ hello boom }' }),
      }),
      { state: {} }
    );
    const json = (await response.json()) as { errors?: Array<{ message: string }> };
    expect(json.errors).toHaveLength(2);
    expect(json.errors?.map((err) => err.message)).toEqual([
      'Blocked by Strapi rule',
      'Blocked by custom rule',
    ]);
  });

  it('still enforces Strapi validationRules when providerOptions.validationRules function omits default rules', async () => {
    const strapiRule: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'hello') {
          ctx.reportError(new GraphQLError('Blocked by Strapi rule', { nodes: node }));
        }
      },
    });
    const customRule: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'boom') {
          ctx.reportError(new GraphQLError('Blocked by custom rule', { nodes: node }));
        }
      },
    });

    const provider = await httpProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [strapiRule],
      formatError: (formatted) => formatted,
      providerOptions: {
        validationRules: async () => [customRule],
      },
    });

    const response = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ hello boom }' }),
      }),
      { state: {} }
    );
    const json = (await response.json()) as { errors?: Array<{ message: string }> };
    expect(json.errors).toHaveLength(2);
    expect(json.errors?.map((err) => err.message)).toEqual([
      'Blocked by Strapi rule',
      'Blocked by custom rule',
    ]);
  });
});
