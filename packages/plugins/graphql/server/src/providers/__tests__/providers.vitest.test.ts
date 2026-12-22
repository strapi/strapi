import { buildSchema } from 'graphql';
import { describe, expect, it, vi } from 'vitest';

import { createGraphQLProvider, DEFAULT_GRAPHQL_PROVIDER, resolveGraphQLProvider } from '../index';
import type { GraphQLProviderInitOptions } from '../types';

describe('resolveGraphQLProvider', () => {
  it('defaults to @strapi/provider-graphql-yoga when no provider is configured', () => {
    const resolved = resolveGraphQLProvider(undefined);

    expect(DEFAULT_GRAPHQL_PROVIDER).toBe('@strapi/provider-graphql-yoga');
    expect(typeof resolved.init).toBe('function');
  });

  it('rejects string provider names in v6 with a migration message', () => {
    expect(() => resolveGraphQLProvider('@strapi/provider-graphql-yoga' as any)).toThrow(
      'String GraphQL provider names ("@strapi/provider-graphql-yoga") are not supported in v6'
    );
  });

  it('accepts a provider module object directly', () => {
    const providerModule = {
      init: () => ({ fetch: async () => new Response(), isPlaygroundEnabled: () => false }),
    };

    expect(resolveGraphQLProvider(providerModule)).toBe(providerModule);
  });

  it('throws when the configured provider does not expose init()', () => {
    expect(() => resolveGraphQLProvider({} as any)).toThrow(
      'GraphQL plugin requires a valid provider module exporting an init() function'
    );
  });
});

describe('createGraphQLProvider', () => {
  it('calls provider.init with options and returns the instance', async () => {
    const init = vi.fn(async () => ({
      fetch: async () => new Response(),
      isPlaygroundEnabled: () => true,
    }));

    const options: GraphQLProviderInitOptions = {
      schema: buildSchema('type Query { hello: String }'),
      endpoint: '/graphql',
      landingPage: false,
      validationRules: [],
      formatError: (formattedError) => formattedError,
      providerOptions: { flag: 1 },
    };

    const instance = await createGraphQLProvider({ init }, options);

    expect(init).toHaveBeenCalledWith(options);
    expect(instance.isPlaygroundEnabled()).toBe(true);
  });
});
