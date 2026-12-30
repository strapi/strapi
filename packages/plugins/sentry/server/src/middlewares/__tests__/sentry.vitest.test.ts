import { describe, expect, it, vi } from 'vitest';
import * as Sentry from '@sentry/node';
import type { Core } from '@strapi/strapi';

import sentryMiddleware from '../sentry';

const STRAPI_VERSION = '5.0.0';

type Middleware = (ctx: unknown, next: () => Promise<void>) => Promise<void>;

const setup = () => {
  const scope = { addEventProcessor: vi.fn(), setTag: vi.fn() };
  const sentryService = {
    init: vi.fn(),
    getInstance: vi.fn(() => Sentry),
    sendError: vi.fn((_error: Error, configureScope: (s: typeof scope) => void) => {
      configureScope(scope);
    }),
  };
  let middleware: Middleware | undefined;
  const info = { strapi: STRAPI_VERSION };
  const strapi = {
    // Mirrors the config provider: the startup copy as own keys, plus `get` over the live tree
    config: {
      info,
      get: vi.fn((key: string) => (key === 'info.strapi' ? info.strapi : undefined)),
    },
    plugin: vi.fn(() => ({ service: vi.fn(() => sentryService) })),
    server: {
      use: vi.fn((fn: Middleware) => {
        middleware = fn;
      }),
    },
  };

  sentryMiddleware({ strapi: strapi as unknown as Core.Strapi });

  return { scope, sentryService, getMiddleware: () => middleware! };
};

describe('Sentry middleware', () => {
  it('tags errors sent to Sentry with the Strapi version', async () => {
    const { scope, sentryService, getMiddleware } = setup();
    const error = new Error('boom');
    const ctx = { method: 'GET', _matchedRoute: '/api/articles', request: {} };

    await expect(
      getMiddleware()(ctx, async () => {
        throw error;
      })
    ).rejects.toBe(error);

    expect(sentryService.sendError).toHaveBeenCalledWith(error, expect.any(Function));
    expect(scope.setTag).toHaveBeenCalledWith('strapi_version', STRAPI_VERSION);
    expect(scope.setTag).toHaveBeenCalledWith('transaction', 'GET /api/articles');
  });

  it('adds only the method and path of the request to the event', async () => {
    const { scope, getMiddleware } = setup();
    const ctx = {
      method: 'POST',
      path: '/api/auth/local',
      origin: 'http://localhost:1337',
      _matchedRoute: '/api/auth/local',
      request: {
        method: 'POST',
        url: '/api/auth/local?lang=en',
        originalUrl: '/api/auth/local?lang=en',
        protocol: 'http',
        hostname: 'localhost:1337',
        query: { lang: 'en' },
        headers: {
          host: 'localhost:1337',
          authorization: 'Bearer abc',
          cookie: 'koa.sess=xyz',
        },
        body: { identifier: 'editor@example.com', password: 'example-password' },
      },
    };

    await expect(
      getMiddleware()(ctx, async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    const processEvent = scope.addEventProcessor.mock.calls[0][0];
    const event = processEvent({});

    expect(event.request).toEqual({ method: 'POST', url: 'http://localhost:1337/api/auth/local' });
    expect(event.user).toBeUndefined();
  });
});
