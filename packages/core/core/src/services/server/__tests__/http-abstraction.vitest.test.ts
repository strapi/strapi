import type { AddressInfo } from 'node:net';
import { describe, it, expect } from 'vitest';
import type { Core } from '@strapi/types';

import {
  createRouteRegistry,
  matchStrapiRoutePath,
  validateStrapiRoutePath,
} from '../route-registry';
import {
  createHonoRouteMatcher,
  createKoaRouteMatcher,
  type RouteMatcherAdapter,
} from '../route-matchers';
import { createServer } from '../index';
import requestCtx from '../../request-context';

const createMockStrapi = (): Core.Strapi =>
  ({
    config: {
      get: (_key: string, defaultValue?: unknown) => defaultValue,
    },
    log: {
      error() {},
      warn() {},
      info() {},
      debug() {},
    },
    stopWithError(err: unknown) {
      throw err instanceof Error ? err : new Error(String(err));
    },
  }) as unknown as Core.Strapi;

describe('Strapi RouteRegistry & path syntax validation', () => {
  it('accepts static, :param, :param?, and trailing * segments', () => {
    expect(validateStrapiRoutePath('/')).toBe('/');
    expect(validateStrapiRoutePath('/_health')).toBe('/_health');
    expect(validateStrapiRoutePath('/api/articles/:id')).toBe('/api/articles/:id');
    expect(validateStrapiRoutePath('/api/articles/:id?')).toBe('/api/articles/:id?');
    expect(validateStrapiRoutePath('/uploads/*')).toBe('/uploads/*');
    expect(validateStrapiRoutePath('api//articles/')).toBe('/api/articles');
  });

  it('rejects router-specific regexes and unsupported patterns so routers can be swapped safely', () => {
    expect(() => validateStrapiRoutePath('/users/:id(\\d+)')).toThrow(
      /outside Strapi's supported path syntax/
    );
    expect(() => validateStrapiRoutePath('/((?!uploads/).+)')).toThrow(
      /outside Strapi's supported path syntax/
    );
    expect(() => validateStrapiRoutePath('/posts/:date{[0-9]+}')).toThrow(
      /outside Strapi's supported path syntax/
    );
    expect(() => validateStrapiRoutePath('/a/*/b')).toThrow(/only allowed as the final segment/);
  });

  it('matches Strapi route patterns directly with zero external router dependency', () => {
    expect(matchStrapiRoutePath('/_health', '/_health')).toEqual({});
    expect(matchStrapiRoutePath('/_health', '/other')).toBeNull();
    expect(matchStrapiRoutePath('/api/:model/:id', '/api/articles/doc%201')).toEqual({
      model: 'articles',
      id: 'doc 1',
    });
    expect(matchStrapiRoutePath('/optional/:uid?', '/optional')).toEqual({});
    expect(matchStrapiRoutePath('/optional/:uid?', '/optional/abc')).toEqual({ uid: 'abc' });
    expect(matchStrapiRoutePath('/files/*', '/files/a/b/c.png')).toEqual({});
    expect(matchStrapiRoutePath('/files/*', '/files')).toEqual({});
    expect(matchStrapiRoutePath('/files/*', '/other/a')).toBeNull();
  });

  it('stores routes as plain data and exposes framework-agnostic RouteDescriptors via list()', () => {
    const registry = createRouteRegistry();
    registry.add({
      method: 'GET',
      prefix: '/api',
      path: '/articles/:id',
      info: { apiName: 'article' },
      handler: (ctx) => ctx.response.json({ id: ctx.params.id }),
    });

    expect(registry.list()).toEqual([
      {
        method: 'GET',
        methods: ['GET'],
        path: '/api/articles/:id',
        prefix: '/api',
        info: { apiName: 'article' },
      },
    ]);
  });
});

describe.each<{
  name: string;
  create: (r: ReturnType<typeof createRouteRegistry>) => RouteMatcherAdapter;
}>([
  { name: 'hono', create: createHonoRouteMatcher },
  { name: 'koa', create: createKoaRouteMatcher },
])('Swappable RouteMatcherAdapter parity ($name)', ({ create }) => {
  it('executes identical Strapi HttpContext handlers, middlewares, cookies, and replaceRoute()', async () => {
    const registry = createRouteRegistry();
    registry.use('/api', async (ctx, next) => {
      ctx.state.scoped = true;
      ctx.response.set('x-scoped', 'yes');
      return next();
    });
    registry.add({
      method: 'GET',
      prefix: '/api',
      path: '/articles/:id',
      handler(ctx) {
        return ctx.response.json({
          id: ctx.params.id,
          scoped: ctx.state.scoped,
          als: requestCtx.get()?.state?.scoped,
        });
      },
    });
    registry.add({
      method: 'POST',
      path: '/cookies',
      async handler(ctx) {
        const body = await ctx.json<{ name: string }>();
        ctx.cookies.set('a', body.name, { httpOnly: true, path: '/' });
        ctx.cookies.set('b', '2', { sameSite: 'Lax', path: '/' });
        return ctx.response.created({ ok: true });
      },
    });
    registry.add({
      method: 'GET',
      path: '/optional/:uid?',
      handler(ctx) {
        return ctx.response.json({ uid: ctx.params.uid ?? null });
      },
    });

    const matcher = create(registry);

    const res = await matcher.match(new Request('http://localhost/api/articles/99'));
    expect(res?.status).toBe(200);
    expect(res?.headers.get('x-scoped')).toBe('yes');
    await expect(res?.json()).resolves.toEqual({ id: '99', scoped: true, als: true });

    const unmatched = await matcher.match(new Request('http://localhost/nope'));
    expect(unmatched).toBeUndefined();

    const cookieRes = await matcher.match(
      new Request('http://localhost/cookies', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'strapi' }),
      })
    );
    expect(cookieRes?.status).toBe(201);
    const setCookies = (
      cookieRes?.headers as Headers & { getSetCookie?: () => string[] }
    )?.getSetCookie?.();
    expect(setCookies).toHaveLength(2);

    await expect(
      (await matcher.match(new Request('http://localhost/optional')))?.json()
    ).resolves.toEqual({ uid: null });
    await expect(
      (await matcher.match(new Request('http://localhost/optional/v6')))?.json()
    ).resolves.toEqual({ uid: 'v6' });

    registry.replace('GET', '/optional/:uid?', {
      method: 'GET',
      path: '/optional/:uid?',
      handler(ctx) {
        return ctx.response.json({ replaced: true, uid: ctx.params.uid ?? null });
      },
    });
    await expect(
      (await matcher.match(new Request('http://localhost/optional/v6')))?.json()
    ).resolves.toEqual({ replaced: true, uid: 'v6' });
  });
});

describe('createServer() integration with Strapi HttpContext & RouteRegistry', () => {
  it('serves framework-agnostic routes, middlewares, cookies, requestContext ALS, and replaceRoute() on Koa', async () => {
    const server = createServer(createMockStrapi());

    server.useHttp('/v6', async (ctx, next) => {
      ctx.state.fromMiddleware = 'hello-als';
      ctx.response.set('x-strapi-v6', 'agnostic');
      return next();
    });

    server.route({
      method: 'GET',
      path: '/v6/ping/:name',
      handler(ctx) {
        const activeCtx = requestCtx.get();
        return ctx.response.json({
          pong: ctx.params.name,
          q: ctx.query.q,
          session: ctx.cookies.get('sid') ?? null,
          alsState: activeCtx?.state?.fromMiddleware,
        });
      },
    });

    server.route({
      method: 'POST',
      path: '/v6/items',
      async handler(ctx) {
        const body = await ctx.json<{ title: string }>();
        ctx.cookies.set('a', '1', { httpOnly: true, path: '/' });
        ctx.cookies.set('b', '2', { sameSite: 'Lax', path: '/' });
        return ctx.response.created({ created: body.title });
      },
    });

    server.route({
      method: 'GET',
      path: '/v6/redirect',
      handler(ctx) {
        return ctx.response.redirect('/v6/target', 302);
      },
    });

    server.route({
      method: 'GET',
      path: '/v6/optional/:uid?',
      handler(ctx) {
        return ctx.response.json({ uid: ctx.params.uid ?? null });
      },
    });

    server.route({
      method: 'GET',
      path: '/v6/files/*',
      handler(ctx) {
        return ctx.response.json({ path: ctx.path });
      },
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.httpServer.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      // Native /_health registered via RouteRegistry
      const health = await fetch(`${base}/_health`);
      expect(health.status).toBe(204);
      expect(health.headers.get('strapi')).toBe('You are so French!');

      // Params, query, cookies, scoped middleware, and AsyncLocalStorage requestContext
      const first = await fetch(`${base}/v6/ping/ben?q=ok`, {
        headers: { cookie: 'sid=abc123' },
      });
      expect(first.status).toBe(200);
      expect(first.headers.get('x-strapi-v6')).toBe('agnostic');
      await expect(first.json()).resolves.toEqual({
        pong: 'ben',
        q: 'ok',
        session: 'abc123',
        alsState: 'hello-als',
      });
      expect(requestCtx.get()).toBeUndefined();

      // POST JSON + multiple Set-Cookie headers + 201 created
      const created = await fetch(`${base}/v6/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'v6' }),
      });
      expect(created.status).toBe(201);
      await expect(created.json()).resolves.toEqual({ created: 'v6' });
      const cookies = (
        created.headers as Headers & { getSetCookie?: () => string[] }
      ).getSetCookie?.();
      expect(cookies).toHaveLength(2);
      expect(cookies?.[0]).toContain('a=1');
      expect(cookies?.[1]).toContain('b=2');

      // Redirect preserves 302 status and Location header
      const redir = await fetch(`${base}/v6/redirect`, { redirect: 'manual' });
      expect(redir.status).toBe(302);
      expect(redir.headers.get('location')).toBe('/v6/target');

      // Optional params and wildcard
      await expect((await fetch(`${base}/v6/optional`)).json()).resolves.toEqual({ uid: null });
      await expect((await fetch(`${base}/v6/optional/42`)).json()).resolves.toEqual({ uid: '42' });
      await expect((await fetch(`${base}/v6/files/a/b.png`)).json()).resolves.toEqual({
        path: '/v6/files/a/b.png',
      });

      // replaceRoute() hot-recompiles without restarting the server
      server.replaceRoute('GET', '/v6/ping/:name', {
        method: 'GET',
        path: '/v6/ping/:name',
        handler(ctx) {
          return ctx.response.json({ pong: `${ctx.params.name}-v2` });
        },
      });
      await expect((await fetch(`${base}/v6/ping/ben`)).json()).resolves.toEqual({
        pong: 'ben-v2',
      });

      // listHttpRoutes() lists all RouteRegistry routes; /_health is not duplicated on legacy router
      expect(server.listHttpRoutes().map((r) => `${r.method} ${r.path}`)).toContain('ALL /_health');
      expect(server.listHttpRoutes().map((r) => `${r.method} ${r.path}`)).toContain(
        'GET /v6/ping/:name'
      );
      expect(server.listRoutes().some((layer) => layer.path === '/_health')).toBe(false);
    } finally {
      await server.destroy();
    }
  });
});
