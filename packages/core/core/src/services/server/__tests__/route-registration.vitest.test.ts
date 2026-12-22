import type { Core, UID } from '@strapi/types';
import { describe, expect, test } from 'vitest';

import { createAPI } from '../api';
import composeEndpoint from '../compose-endpoint';
import { createServer } from '../index';
import { createRouteRegistry } from '../route-registry';

const strapi = {
  config: {
    get: (_key: string, defaultValue?: unknown) => defaultValue,
  },
  get(name: string) {
    if (name === 'policies') {
      return { resolve: () => [] };
    }

    return undefined;
  },
  log: {
    error: () => undefined,
    warn: () => undefined,
  },
} as any;

describe('server route registration', () => {
  test('lists the api routes as RouteDescriptors and mounts them onto a parent RouteRegistry', () => {
    const api = createAPI(strapi, { prefix: '/api', type: 'content-api' });

    expect(api.listRoutes()).toEqual([]);

    api.routes([
      {
        method: 'GET',
        path: '/articles',
        handler: () => undefined,
      },
    ]);

    expect(api.listRoutes().map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/articles']);

    const parent = createRouteRegistry();
    api.mount(parent);

    expect(parent.list().map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/articles']);
  });

  test('rejects router-specific regex paths at route registration time', () => {
    const registry = createRouteRegistry();

    expect(() =>
      composeEndpoint(strapi)(
        {
          method: 'GET',
          path: ' /users/:id(\\d+) ',
          handler: () => undefined,
          info: {},
        } as any,
        { registry }
      )
    ).toThrow(/Error creating endpoint GET/);
  });

  test('registers valid Strapi route grammar paths and normalizes surrounding whitespace', () => {
    const registry = createRouteRegistry();

    composeEndpoint(strapi)(
      {
        method: 'GET',
        path: ' /users/:id ',
        handler: () => undefined,
        info: {},
      } as any,
      { registry }
    );

    expect(registry.list().map((route) => route.path)).toContain('/users/:id');
  });

  test('trims a string handler before resolving its controller', () => {
    const registry = createRouteRegistry();
    const controllers: Partial<Record<UID.Controller, unknown>> = {
      'api::article.article': { find: () => undefined },
    };
    const route: Core.Route = {
      method: 'GET',
      path: '/articles',
      // Padded on purpose: route files are user config, so the handler can arrive untrimmed
      handler: '  api::article.article.find  ' as Core.Route['handler'],
      info: { type: 'content-api' },
    };

    composeEndpoint({ ...strapi, controller: (uid: UID.Controller) => controllers[uid] })(route, {
      registry,
    });

    expect(registry.list().map((entry) => entry.path)).toContain('/articles');
  });

  test('lists /_health on the unified server route registry', async () => {
    const server = createServer(strapi);

    try {
      expect(server.listRoutes().some((route) => route.path === '/_health')).toBe(true);
    } finally {
      await server.destroy();
    }
  });
});

describe('server route registration — string handlers', () => {
  test('resolves a string handler written with surrounding whitespace', () => {
    const registry = createRouteRegistry();
    const find = () => undefined;
    const controller = (uid: string) => (uid === 'api::article.article' ? { find } : undefined);

    composeEndpoint({ ...strapi, controller } as any)(
      {
        method: 'GET',
        path: '/articles',
        handler: '  api::article.article.find  ',
        info: {},
      } as any,
      { registry }
    );

    expect(registry.list().map((entry) => entry.path)).toContain('/articles');
  });
});
