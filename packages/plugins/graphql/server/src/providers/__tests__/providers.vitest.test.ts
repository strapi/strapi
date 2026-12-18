import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSchema } from 'graphql';
import { describe, expect, it, vi } from 'vitest';

import { createGraphQLProvider, DEFAULT_GRAPHQL_PROVIDER, resolveGraphQLProvider } from '../index';
import type { GraphQLProviderInitOptions } from '../types';

const fixturesDir = path.dirname(fileURLToPath(import.meta.url));
const providerWithDefaultPath = path.join(
  fixturesDir,
  '../../__tests__/fixtures/provider-with-default.cjs'
);
const providerMissingInitPath = path.join(
  fixturesDir,
  '../../__tests__/fixtures/provider-missing-init.cjs'
);

describe('resolveGraphQLProvider', () => {
  it('defaults to @strapi/provider-graphql-yoga when no provider is configured', () => {
    const resolved = resolveGraphQLProvider(undefined);

    expect(DEFAULT_GRAPHQL_PROVIDER).toBe('@strapi/provider-graphql-yoga');
    expect(typeof resolved.init).toBe('function');
  });

  it('throws a clear error when the provider string is empty', () => {
    expect(() => resolveGraphQLProvider('   ')).toThrow('GraphQL plugin requires a valid provider');
  });

  it('throws a clear error when the provider package is not installed', () => {
    expect(() => resolveGraphQLProvider('does-not-exist-provider')).toThrow(
      'Could not load GraphQL provider "does-not-exist-provider"'
    );
  });

  it('accepts a provider module object directly', () => {
    const providerModule = {
      init: () => ({ fetch: async () => new Response(), isPlaygroundEnabled: () => false }),
    };

    expect(resolveGraphQLProvider(providerModule)).toBe(providerModule);
  });

  it('unwraps a default export that exposes init()', () => {
    const resolved = resolveGraphQLProvider(providerWithDefaultPath);

    expect(typeof resolved.init).toBe('function');
  });

  it('throws when the loaded module does not expose init()', () => {
    expect(() => resolveGraphQLProvider(providerMissingInitPath)).toThrow(
      'does not export an init() function'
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
