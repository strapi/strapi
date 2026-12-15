import type { Core } from '@strapi/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { bootstrap, getOperationLimitsWarning } from '../bootstrap';
import type { GraphQLProviderModule } from '../providers';

describe('getOperationLimitsWarning', () => {
  const recommendation = 'defaultLimit: 25, maxLimit: 100, depthLimit: 10';
  const customRulesNote = 'Custom provider validation rules may independently enforce limits.';
  const documentationUrl = 'https://docs.strapi.io/cms/configurations/plugins';

  it.each([
    [{ depthLimit: 10, maxLimit: -1 }, 'maxLimit'],
    [{ depthLimit: 10, maxLimit: undefined }, 'maxLimit'],
    [{ depthLimit: 10, maxLimit: null }, 'maxLimit'],
    [{ depthLimit: 10, maxLimit: Number.NaN }, 'maxLimit'],
    [{ depthLimit: 10, maxLimit: Number.POSITIVE_INFINITY }, 'maxLimit'],
    [{ depthLimit: 10, maxLimit: Number.NEGATIVE_INFINITY }, 'maxLimit'],
    [{ depthLimit: 10, maxLimit: 0 }, 'maxLimit'],
    [{ depthLimit: 10, maxLimit: -2 }, 'maxLimit'],
    [{ depthLimit: undefined, maxLimit: 100 }, 'depthLimit'],
    [{ depthLimit: null, maxLimit: 100 }, 'depthLimit'],
    [{ depthLimit: Number.NaN, maxLimit: 100 }, 'depthLimit'],
    [{ depthLimit: Number.POSITIVE_INFINITY, maxLimit: 100 }, 'depthLimit'],
    [{ depthLimit: Number.NEGATIVE_INFINITY, maxLimit: 100 }, 'depthLimit'],
    [{ depthLimit: 0, maxLimit: 100 }, 'depthLimit'],
    [{ depthLimit: -1, maxLimit: 100 }, 'depthLimit'],
  ])('warns for unbounded or invalid built-in limits: %s', (config, keys) => {
    const warning = getOperationLimitsWarning(config);

    expect(warning).toContain(`unbounded or invalid for: ${keys}.`);
    expect(warning).toContain(recommendation);
    expect(warning).toContain(customRulesNote);
    expect(warning).toContain(documentationUrl);
  });

  it.each([1, 100, Number.MAX_SAFE_INTEGER])(
    'does not warn when maxLimit is a bounded positive value: %s',
    (maxLimit) => {
      expect(getOperationLimitsWarning({ depthLimit: 10, maxLimit })).toBeUndefined();
    }
  );

  it('still warns when custom provider validation rules are present', () => {
    const configWithCustomRules = {
      depthLimit: undefined,
      maxLimit: -1,
      providerOptions: { validationRules: [vi.fn()] },
    };
    const warning = getOperationLimitsWarning(configWithCustomRules);

    expect(warning).toContain('depthLimit, maxLimit');
    expect(warning).toContain(recommendation);
    expect(warning).toContain(customRulesNote);
  });
});

describe('bootstrap provider integration & operation-limit warning', () => {
  const mockEvents: string[] = [];
  const mockProviderDestroy = vi.fn(async () => {});
  const mockProviderFetch = vi.fn(async () => new Response(JSON.stringify({ data: {} })));
  const mockProviderInit = vi.fn();

  const mockProvider: GraphQLProviderModule = {
    init: mockProviderInit,
  };

  beforeEach(() => {
    mockEvents.length = 0;
    mockProviderDestroy.mockClear();
    mockProviderFetch.mockClear();
    mockProviderInit.mockClear();
    mockProviderInit.mockImplementation(async () => {
      mockEvents.push('provider-init');
      return {
        fetch: mockProviderFetch,
        isPlaygroundEnabled: () => false,
        destroy: mockProviderDestroy,
      };
    });
  });

  const createStrapi = ({
    depthLimit,
    maxLimit,
    providerOptions,
  }: {
    depthLimit: unknown;
    maxLimit: unknown;
    providerOptions?: Record<string, unknown>;
  }) => {
    const operationWarning = vi.fn((message: string) => {
      if (message.startsWith('Built-in GraphQL operation limits')) {
        mockEvents.push('operation-warning');
      }
    });
    const plugin: Record<string, any> = {
      config: vi.fn((key: string) => {
        const config = {
          endpoint: '/graphql',
          depthLimit,
          maxLimit,
          landingPage: false,
          provider: mockProvider,
          providerOptions,
        };

        return config[key as keyof typeof config];
      }),
      service: vi.fn((name: string) => {
        if (name === 'content-api') {
          return { buildSchema: vi.fn(() => ({ type: 'schema', getTypeMap: () => ({}) })) };
        }

        return { playground: { setEnabled: vi.fn(), isEnabled: vi.fn(() => false) } };
      }),
    };
    const strapi = {
      plugin: vi.fn(() => plugin),
      log: {
        warn: operationWarning,
        debug: vi.fn(),
        error: vi.fn(),
      },
      server: { routes: vi.fn() },
      auth: { authenticate: vi.fn() },
    };

    return { strapi: strapi as unknown as Core.Strapi, plugin, operationWarning };
  };

  it('passes providerOptions through to provider.init without mutating them and hooks destroy', async () => {
    const providerOptions = Object.freeze({ customFlag: true });
    const { strapi, plugin } = createStrapi({ depthLimit: 10, maxLimit: 100, providerOptions });

    await bootstrap({ strapi });

    expect(mockProviderInit).toHaveBeenCalledTimes(1);
    const [initOptions] = mockProviderInit.mock.calls[0];
    expect(initOptions.endpoint).toBe('/graphql');
    expect(initOptions.landingPage).toBe(false);
    expect(initOptions.providerOptions).toEqual({ customFlag: true });
    expect(initOptions.validationRules).toHaveLength(1);

    await plugin.destroy();
    expect(mockProviderDestroy).toHaveBeenCalledTimes(1);
  });

  it('logs one warning before initializing the provider when both built-in limits are unbounded', async () => {
    const { strapi, operationWarning } = createStrapi({ depthLimit: undefined, maxLimit: -1 });

    await bootstrap({ strapi });

    expect(operationWarning).toHaveBeenCalledTimes(1);
    expect(operationWarning).toHaveBeenCalledWith(expect.stringContaining('depthLimit, maxLimit'));
    expect(mockProviderInit).toHaveBeenCalledTimes(1);
    expect(mockEvents).toEqual(['operation-warning', 'provider-init']);
  });

  it('does not log an operation-limit warning when both built-in limits are bounded', async () => {
    const { strapi, operationWarning } = createStrapi({ depthLimit: 10, maxLimit: 100 });

    await bootstrap({ strapi });

    expect(operationWarning).not.toHaveBeenCalledWith(
      expect.stringContaining('Built-in GraphQL operation limits')
    );
  });

  it.each([
    { depthLimit: undefined, maxLimit: 100 },
    { depthLimit: 10, maxLimit: 0 },
  ])(
    'logs one operation-limit warning when exactly one control is unbounded or invalid',
    async (limits) => {
      const { strapi, operationWarning } = createStrapi(limits);

      await bootstrap({ strapi });

      expect(operationWarning).toHaveBeenCalledTimes(1);
      expect(operationWarning).toHaveBeenCalledWith(
        expect.stringContaining('Built-in GraphQL operation limits')
      );
    }
  );
});
