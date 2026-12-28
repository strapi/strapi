import { describe, expect, test } from 'vitest';

import { createGraphQLProvider } from '../factories';

describe('factories.createGraphQLProvider', () => {
  test('returns the provider module it receives', () => {
    const providerModule = {
      init: () => ({
        async fetch() {
          return new Response();
        },
        isPlaygroundEnabled: () => false,
      }),
    };

    expect(createGraphQLProvider(providerModule)).toBe(providerModule);
  });
});
