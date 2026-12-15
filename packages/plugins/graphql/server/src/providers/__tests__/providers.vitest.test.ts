import { describe, it, expect } from 'vitest';

import { resolveGraphQLProvider } from '../index';

describe('resolveGraphQLProvider', () => {
  it('throws a clear error when no provider is configured', () => {
    expect(() => resolveGraphQLProvider(undefined as unknown as string)).toThrow(
      'GraphQL plugin requires a configured provider'
    );
  });

  it('throws a clear error when the provider string is empty', () => {
    expect(() => resolveGraphQLProvider('   ')).toThrow(
      'GraphQL plugin requires a configured provider'
    );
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
});
