import { describe, it, expect, vi } from 'vitest';
import { ApolloServerPluginLandingPageDisabled } from '@apollo/server/plugin/disabled';
import type { ApolloServerPlugin } from '@apollo/server';
import {
  GraphQLError,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  type GraphQLFormattedError,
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

  it('invokes Strapi formatError on parse, validation, and execution errors', async () => {
    const formatError = vi.fn((formatted) => ({
      ...formatted,
      message: `Sanitized: ${formatted.message}`,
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

    // 1. Parse error
    const parseResponse = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ unclosed' }),
      }),
      { state: {} }
    );
    const parseJson = (await parseResponse.json()) as {
      errors?: Array<{ message: string; extensions?: { code?: string } }>;
    };
    expect(formatError).toHaveBeenCalledTimes(1);
    expect(parseJson.errors?.[0]?.message).toContain('Sanitized:');
    expect(parseJson.errors?.[0]?.extensions?.code).toBe('STRAPI_TEST');

    // 2. Validation error (from Strapi's validationRules)
    const validationResponse = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ hello }' }),
      }),
      { state: {} }
    );
    const validationJson = (await validationResponse.json()) as {
      errors?: Array<{ message: string; extensions?: { code?: string } }>;
    };
    expect(formatError).toHaveBeenCalledTimes(2);
    expect(validationJson.errors?.[0]?.message).toBe('Sanitized: Blocked by validation rule');
    expect(validationJson.errors?.[0]?.extensions?.code).toBe('STRAPI_TEST');

    // 3. Execution error
    const executionResponse = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ boom }' }),
      }),
      { state: {} }
    );
    const executionJson = (await executionResponse.json()) as {
      errors?: Array<{ message: string; extensions?: { code?: string } }>;
    };
    expect(formatError).toHaveBeenCalledTimes(3);
    expect(executionJson.errors?.[0]?.message).toBe('Sanitized: sensitive db error');
    expect(executionJson.errors?.[0]?.extensions?.code).toBe('STRAPI_TEST');

    await provider.destroy?.();
  });

  it('returns valid unquoted Apollo CDN CSP directives when landingPage is enabled and empty when disabled', async () => {
    const enabledProvider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    const directives = enabledProvider.getCspDirectives?.();
    expect(directives).toEqual({
      'script-src': [
        "'self'",
        "'unsafe-inline'",
        'https://embeddable-sandbox.cdn.apollographql.com',
      ],
      'img-src': ['https://apollo-server-landing-page.cdn.apollographql.com'],
      'manifest-src': ["'self'", 'https://apollo-server-landing-page.cdn.apollographql.com'],
      'frame-src': ["'self'", 'https://sandbox.embed.apollographql.com'],
    });
    expect(directives?.['img-src']).not.toContain(
      "'apollo-server-landing-page.cdn.apollographql.com'"
    );

    await enabledProvider.destroy?.();

    const disabledProvider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    expect(disabledProvider.isPlaygroundEnabled()).toBe(false);
    expect(disabledProvider.getCspDirectives?.()).toEqual({});

    await disabledProvider.destroy?.();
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
    const rejectBoom: ValidationRule = (ctx) => ({
      Field(node) {
        if (node.name.value === 'boom') {
          ctx.reportError(new GraphQLError('Blocked by Strapi rule', { nodes: node }));
        }
      },
    });

    const rejectHello: ValidationRule = (ctx) => ({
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
      validationRules: [rejectBoom],
      formatError: (formatted) => formatted,
      providerOptions: { validationRules: [rejectHello] },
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
    const messages = json.errors?.map((e) => e.message) ?? [];
    expect(messages).toContain('Blocked by Strapi rule');
    expect(messages).toContain('Blocked in providerOptions');

    await provider.destroy?.();
  });

  it('chains providerOptions.formatError into Strapi formatError so sanitization always runs', async () => {
    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError: (formatted) => ({
        ...formatted,
        message: 'Sanitized Error',
        extensions: { ...formatted.extensions, sanitized: true },
      }),
      providerOptions: {
        formatError: (formatted: GraphQLFormattedError) => ({
          ...formatted,
          extensions: { ...formatted.extensions, fromUser: true },
        }),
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
    const json = (await response.json()) as {
      errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
    };
    expect(json.errors?.[0]?.message).toBe('Sanitized Error');
    expect(json.errors?.[0]?.extensions).toMatchObject({ fromUser: true, sanitized: true });

    await provider.destroy?.();
  });

  it('serves the default Apollo landing page HTML when landingPage is true and no custom plugin is set', async () => {
    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: {},
    });

    const response = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'GET',
        headers: { accept: 'text/html' },
      }),
      { state: {} }
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<title>Apollo Server</title>');

    await provider.destroy?.();
  });

  it('allows a custom landing-page plugin in providerOptions.plugins to override the default', async () => {
    const customLandingPage: ApolloServerPlugin = {
      async serverWillStart() {
        return {
          async renderLandingPage() {
            return { html: '<html><body>Custom Landing Page</body></html>' };
          },
        };
      },
    };

    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: { plugins: [customLandingPage] },
    });

    const response = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'GET',
        headers: { accept: 'text/html' },
      }),
      { state: {} }
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Custom Landing Page');
    expect(provider.isPlaygroundEnabled()).toBe(true);

    await provider.destroy?.();
  });

  it('honors ApolloServerPluginLandingPageDisabled in providerOptions.plugins', async () => {
    const provider = await apolloProvider.init({
      schema: createTestSchema(),
      endpoint: '/graphql',
      landingPage: true,
      validationRules: [],
      formatError: (formatted) => formatted,
      providerOptions: { plugins: [ApolloServerPluginLandingPageDisabled()] },
    });

    expect(provider.isPlaygroundEnabled()).toBe(false);
    expect(provider.getCspDirectives?.()).toEqual({});

    const response = await provider.fetch(
      new Request('http://localhost:1337/graphql', {
        method: 'GET',
        headers: { accept: 'text/html' },
      }),
      { state: {} }
    );
    expect(response.status).toBe(400);

    await provider.destroy?.();
  });
});
