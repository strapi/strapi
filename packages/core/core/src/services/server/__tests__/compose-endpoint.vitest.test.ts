import Router from '@koa/router';
import type { Core } from '@strapi/types';
import { z } from '@strapi/utils';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { createRoute } from '../../../factories';
import composeEndpoint from '../compose-endpoint';
import { getRouteParser } from '../validated-input';

// The middleware lists that compose-endpoint hands to koa-compose, one per route.
const composed = vi.hoisted(() => [] as unknown[][]);

vi.mock('koa-compose', async (importOriginal) => {
  const actual = await importOriginal<{ default: (middlewares: unknown[]) => unknown }>();

  return {
    default(middlewares: unknown[]) {
      composed.push(middlewares);

      return actual.default(middlewares);
    },
  };
});

const strapi = {
  get: (name: string) => (name === 'policies' ? { resolve: () => [] } : undefined),
} as unknown as Core.Strapi;

const action: Core.MiddlewareHandler = () => 'ok';

const compose = (route: Core.RouteInput) => {
  composeEndpoint(strapi)({ ...route, info: {} } as Core.Route, { router: new Router() });

  return composed[composed.length - 1];
};

describe('compose-endpoint', () => {
  beforeEach(() => {
    composed.length = 0;
  });

  test('builds the chain of a route not created with createRoute as before: no parse step', () => {
    const middlewares = compose({
      method: 'GET',
      path: '/plain/:id',
      request: { params: { id: z.coerce.number().int() } },
      handler: action,
    });

    // Route info, authenticate, authorize, policies, return body, then the action.
    expect(middlewares).toHaveLength(6);
    expect(middlewares[5]).toBe(action);
  });

  test('parses a created route right before its handler', () => {
    const route = createRoute({
      method: 'GET',
      path: '/created/:id',
      request: { params: { id: z.coerce.number().int() } },
      handler: action,
    });

    const middlewares = compose(route);

    expect(middlewares).toHaveLength(7);
    expect(middlewares[5]).toBe(getRouteParser(route));
    expect(middlewares[6]).toBe(route.handler);
  });

  test('keeps the parse step on a copy of a created route, under a symbol key', () => {
    const route = createRoute({
      method: 'GET',
      path: '/created/:id',
      request: { params: { id: z.coerce.number().int() } },
      handler: 'api::order.order.find',
    });

    expect(getRouteParser({ ...route })).toBe(getRouteParser(route));
    expect(getRouteParser(route)).toEqual(expect.any(Function));
    // A symbol key: route listings and serialization do not carry it.
    expect(Object.keys(route).sort()).toEqual(['handler', 'method', 'path', 'request']);
  });
});
