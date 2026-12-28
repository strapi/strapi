import type { Core } from '@strapi/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  bootstrap,
  getOperationLimitsWarning,
  getTelemetryProviderName,
  prefersHtmlAccept,
  resolveLandingPageEnabled,
} from '../bootstrap';
import type { GraphQLProviderModule } from '../providers';

describe('getTelemetryProviderName', () => {
  it('returns the default Yoga package name when provider is undefined', () => {
    expect(getTelemetryProviderName(undefined)).toBe('@strapi/provider-graphql-yoga');
  });

  it('returns the trimmed package name for package strings', () => {
    expect(getTelemetryProviderName(' @strapi/provider-graphql-apollo ')).toBe(
      '@strapi/provider-graphql-apollo'
    );
  });

  it('returns "custom" for module objects, local paths, and third-party package names', () => {
    expect(
      getTelemetryProviderName({
        init: () => ({ fetch: async () => new Response(), isPlaygroundEnabled: () => false }),
      })
    ).toBe('custom');
    expect(getTelemetryProviderName('./my-provider')).toBe('custom');
    expect(getTelemetryProviderName('/abs/path/provider.js')).toBe('custom');
    expect(getTelemetryProviderName('C:/Users/alice/provider.js')).toBe('custom');
    expect(getTelemetryProviderName('file:///tmp/provider.js')).toBe('custom');
    expect(getTelemetryProviderName('@acme/private-graphql-provider')).toBe('custom');
  });
});

describe('resolveLandingPageEnabled', () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it('honors boolean landingPage config', () => {
    const strapi = {
      plugin: () => ({
        config: (key: string) => (key === 'landingPage' ? false : undefined),
      }),
      log: { warn: vi.fn() },
    };

    expect(resolveLandingPageEnabled(strapi as unknown as Core.Strapi)).toBe(false);
  });

  it('invokes function landingPage config with strapi', () => {
    const landingFn = vi.fn(() => true);
    const strapi = { id: 'strapi' };
    const wrapped = {
      plugin: () => ({
        config: (key: string) => (key === 'landingPage' ? landingFn : undefined),
      }),
      log: { warn: vi.fn() },
      ...strapi,
    };

    expect(resolveLandingPageEnabled(wrapped as unknown as Core.Strapi)).toBe(true);
    expect(landingFn).toHaveBeenCalledWith(wrapped);
  });

  it('defaults to enabled outside production when landingPage is undefined', () => {
    process.env.NODE_ENV = 'development';
    const strapi = {
      plugin: () => ({
        config: () => undefined,
      }),
      log: { warn: vi.fn() },
    };

    expect(resolveLandingPageEnabled(strapi as unknown as Core.Strapi)).toBe(true);
  });

  it('warns and disables landing page for invalid config values', () => {
    const warn = vi.fn();
    const strapi = {
      plugin: () => ({
        config: (key: string) => (key === 'landingPage' ? 'invalid' : undefined),
      }),
      log: { warn },
    };

    expect(resolveLandingPageEnabled(strapi as unknown as Core.Strapi)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('landing page has been disabled'));
  });
});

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

  it('returns early without routing when the generated schema is empty', async () => {
    const { strapi, plugin } = createStrapi({ depthLimit: 10, maxLimit: 100 });
    plugin.service = vi.fn((name: string) => {
      if (name === 'content-api') {
        return { buildSchema: vi.fn(() => ({})) };
      }
      return { playground: { setEnabled: vi.fn(), isEnabled: vi.fn(() => false) } };
    });

    await bootstrap({ strapi });

    expect(strapi.server.routes).not.toHaveBeenCalled();
    expect(mockProviderInit).not.toHaveBeenCalled();
  });

  it('skips authentication for playground HTML GET requests', async () => {
    const { strapi, plugin } = createStrapi({ depthLimit: 10, maxLimit: 100 });
    const isEnabled = vi.fn(() => true);
    plugin.service = vi.fn((name: string) => {
      if (name === 'content-api') {
        return { buildSchema: vi.fn(() => ({ type: 'schema', getTypeMap: () => ({}) })) };
      }
      return { playground: { setEnabled: vi.fn(), isEnabled } };
    });

    await bootstrap({ strapi });

    const [[routes]] = (strapi.server.routes as ReturnType<typeof vi.fn>).mock.calls;
    const [authMiddleware] = routes[0].handler;
    const ctx = {
      request: {
        method: 'GET',
        url: '/graphql',
        header: { accept: 'text/html,application/json' },
      },
      state: {},
    };
    const next = vi.fn();

    await authMiddleware(ctx, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(strapi.auth.authenticate).not.toHaveBeenCalled();
  });

  it('does not skip authentication for GET requests carrying GraphQL query params', async () => {
    const { strapi, plugin } = createStrapi({ depthLimit: 10, maxLimit: 100 });
    const isEnabled = vi.fn(() => true);
    plugin.service = vi.fn((name: string) => {
      if (name === 'content-api') {
        return { buildSchema: vi.fn(() => ({ type: 'schema', getTypeMap: () => ({}) })) };
      }
      return { playground: { setEnabled: vi.fn(), isEnabled } };
    });

    await bootstrap({ strapi });

    const [[routes]] = (strapi.server.routes as ReturnType<typeof vi.fn>).mock.calls;
    const [authMiddleware] = routes[0].handler;
    const ctx = {
      request: {
        method: 'GET',
        path: '/graphql',
        url: '/graphql?query=%7B__typename%7D',
        header: { accept: 'text/html,application/json' },
      },
      state: {},
    };
    const next = vi.fn();

    await authMiddleware(ctx, next);

    expect(strapi.auth.authenticate).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not skip authentication when Accept prefers JSON over text/html or has q=0', async () => {
    const { strapi, plugin } = createStrapi({ depthLimit: 10, maxLimit: 100 });
    const isEnabled = vi.fn(() => true);
    plugin.service = vi.fn((name: string) => {
      if (name === 'content-api') {
        return { buildSchema: vi.fn(() => ({ type: 'schema', getTypeMap: () => ({}) })) };
      }
      return { playground: { setEnabled: vi.fn(), isEnabled } };
    });

    await bootstrap({ strapi });

    const [[routes]] = (strapi.server.routes as ReturnType<typeof vi.fn>).mock.calls;
    const [authMiddleware] = routes[0].handler;

    for (const accept of [
      'application/json, text/html;q=0.1',
      'text/html;q=0',
      'text/html;q=0.1, */*;q=1',
      'text/html;q=0.5, application/*;q=0.9',
    ]) {
      const ctx = {
        request: {
          method: 'GET',
          path: '/graphql',
          url: '/graphql',
          header: { accept },
        },
        state: {},
      };
      const next = vi.fn();

      await authMiddleware(ctx, next);
      expect(next).not.toHaveBeenCalled();
    }

    expect(strapi.auth.authenticate).toHaveBeenCalledTimes(4);
    expect(
      prefersHtmlAccept(
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'
      )
    ).toBe(true);
    expect(prefersHtmlAccept('text/html;q=0.1, */*;q=1')).toBe(false);
    expect(prefersHtmlAccept('text/html;q=0.5, application/*;q=0.9')).toBe(false);
  });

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
