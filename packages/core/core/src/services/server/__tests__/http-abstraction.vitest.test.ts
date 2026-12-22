import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { describe, it, expect, vi } from 'vitest';
import type { Core, Modules } from '@strapi/types';
import { policy as policyUtils } from '@strapi/utils';

import {
  MalformedRouteParamError,
  createRouteRegistry,
  matchScope,
  matchStrapiRoutePath,
  parseStrapiRoutePath,
} from '../route-registry';
import {
  applyWebResponseToContext,
  createStandaloneHttpContext,
  fromFetchHandler,
} from '../http-context';
import { executeStandaloneRequest } from '../route-matchers';
import { createServer } from '../index';
import { body as bodyMiddleware } from '../../../middlewares/body';
import { errors as errorMiddleware } from '../../../middlewares/errors';
import requestCtx from '../../request-context';

const createMockStrapi = (overrides: Record<string, unknown> = {}): Core.Strapi => {
  const configValues = (overrides.configValues ?? {}) as Record<string, unknown>;
  const warn = vi.fn();
  const error = vi.fn();

  const strapi = {
    config: {
      get: (key: string, defaultValue?: unknown) =>
        key in configValues ? configValues[key] : defaultValue,
    },
    plugin: () => undefined,
    get(name: string) {
      if (name === 'policies') {
        return { resolve: () => [] };
      }
      return undefined;
    },
    log: {
      error,
      warn,
      info() {},
      debug() {},
    },
    stopWithError(err: unknown) {
      throw err instanceof Error ? err : new Error(String(err));
    },
    ...overrides,
  } as unknown as Core.Strapi;

  return strapi;
};

describe('Strapi Route Grammar & RouteRegistry', () => {
  it('accepts static, mixed, :param, trailing :param?, and trailing * / *name segments', () => {
    expect(parseStrapiRoutePath('/').normalized).toBe('/');
    expect(parseStrapiRoutePath('/_health').normalized).toBe('/_health');
    expect(parseStrapiRoutePath('/v1.0/openapi.json').normalized).toBe('/v1.0/openapi.json');
    expect(parseStrapiRoutePath('/.well-known/jwks.json').normalized).toBe(
      '/.well-known/jwks.json'
    );
    expect(parseStrapiRoutePath('/api/articles/:id')).toEqual({
      normalized: '/api/articles/:id',
      segments: [
        { kind: 'static', value: 'api', weight: 5 },
        { kind: 'static', value: 'articles', weight: 5 },
        { kind: 'param', name: 'id', weight: 3 },
      ],
    });
    expect(parseStrapiRoutePath('/v:version').normalized).toBe('/v:version');
    expect(parseStrapiRoutePath('/:slug.json').normalized).toBe('/:slug.json');
    expect(parseStrapiRoutePath('/icon-:id.png').normalized).toBe('/icon-:id.png');
    expect(parseStrapiRoutePath('/api/articles/:id?').normalized).toBe('/api/articles/:id?');
    expect(parseStrapiRoutePath('/api/articles/:a?/:b?').normalized).toBe('/api/articles/:a?/:b?');
    expect(parseStrapiRoutePath('/uploads/*').normalized).toBe('/uploads/*');
    expect(parseStrapiRoutePath('/uploads/*path').normalized).toBe('/uploads/*path');
    expect(parseStrapiRoutePath('api//articles/').normalized).toBe('/api/articles');
  });

  it('rejects dot-segments, regexes, multi-param mixed segments, mid-path optionals, mid-path wildcards, duplicate params, and prototype-pollution names', () => {
    // Dot-segments
    expect(() => parseStrapiRoutePath('/.')).toThrow(/dot-segment/);
    expect(() => parseStrapiRoutePath('/..')).toThrow(/dot-segment/);
    expect(() => parseStrapiRoutePath('/api/./articles')).toThrow(/dot-segment/);
    expect(() => parseStrapiRoutePath('/api/../secret')).toThrow(/dot-segment/);

    // Router-specific regexes
    expect(() => parseStrapiRoutePath('/users/:id(\\d+)')).toThrow(
      /outside Strapi's supported path syntax/
    );
    expect(() => parseStrapiRoutePath('/((?!uploads/).+)')).toThrow(
      /outside Strapi's supported path syntax/
    );
    expect(() => parseStrapiRoutePath('/posts/:date{[0-9]+}')).toThrow(
      /outside Strapi's supported path syntax/
    );
    expect(() => parseStrapiRoutePath('/content-manager/(collection|single)-types/:id')).toThrow(
      /outside Strapi's supported path syntax/
    );

    // Multiple params in a single mixed segment
    expect(() => parseStrapiRoutePath('/:a-:b')).toThrow(/outside Strapi's supported path syntax/);

    // Mid-path optional or optional combined with wildcard
    expect(() => parseStrapiRoutePath('/:a?/b')).toThrow(/trailing positions/);
    expect(() => parseStrapiRoutePath('/:a?/:b')).toThrow(/trailing positions/);
    expect(() => parseStrapiRoutePath('/:a?/*rest')).toThrow(/cannot be combined/);

    // Mid-path wildcard
    expect(() => parseStrapiRoutePath('/a/*/b')).toThrow(/final segment/);
    expect(() => parseStrapiRoutePath('/a/*rest/b')).toThrow(/final segment/);

    // Duplicate param names
    expect(() => parseStrapiRoutePath('/a/:id/b/:id')).toThrow(/duplicate parameter name/);
    expect(() => parseStrapiRoutePath('/v:id/:id')).toThrow(/duplicate parameter name/);
    expect(() => parseStrapiRoutePath('/:path/*path')).toThrow(/duplicate parameter name/);

    // Prototype-pollution param names
    expect(() => parseStrapiRoutePath('/:__proto__')).toThrow(/forbidden/);
    expect(() => parseStrapiRoutePath('/:constructor')).toThrow(/forbidden/);
    expect(() => parseStrapiRoutePath('/:prototype')).toThrow(/forbidden/);
    expect(() => parseStrapiRoutePath('/files/*__proto__')).toThrow(/forbidden/);
  });

  it('matches static, mixed, :param, trailing :param?, and * / *rest patterns and percent-decodes params', () => {
    expect(matchStrapiRoutePath('/_health', '/_health')).toEqual({});
    expect(matchStrapiRoutePath('/_health', '//_health/')).toEqual({});
    expect(matchStrapiRoutePath('/_health', '/other')).toBeNull();

    // Mixed segments
    expect(matchStrapiRoutePath('/v:version', '/v1.2.3')).toEqual({ version: '1.2.3' });
    expect(matchStrapiRoutePath('/v:version', '/v')).toBeNull();
    expect(matchStrapiRoutePath('/:slug.json', '/my%20post.json')).toEqual({ slug: 'my post' });
    expect(matchStrapiRoutePath('/:slug.json', '/.json')).toBeNull();
    expect(matchStrapiRoutePath('/icon-:id.png', '/icon-42.png')).toEqual({ id: '42' });
    expect(matchStrapiRoutePath('/icon-:id.png', '/icon-.png')).toBeNull();

    // Named params + percent decoding
    expect(matchStrapiRoutePath('/api/:model/:id', '/api/articles/doc%201')).toEqual({
      model: 'articles',
      id: 'doc 1',
    });

    // Malformed percent encoding throws MalformedRouteParamError (400)
    expect(() => matchStrapiRoutePath('/api/:id', '/api/%E0%A4%A')).toThrow(
      MalformedRouteParamError
    );

    // Trailing optional params
    expect(matchStrapiRoutePath('/optional/:uid?', '/optional')).toEqual({});
    expect(matchStrapiRoutePath('/optional/:uid?', '/optional/abc')).toEqual({ uid: 'abc' });

    // Trailing wildcard (* and *name)
    expect(matchStrapiRoutePath('/files/*', '/files/a/b/c.png')).toEqual({ '*': 'a/b/c.png' });
    expect(matchStrapiRoutePath('/files/*', '/files')).toEqual({ '*': '' });
    expect(matchStrapiRoutePath('/uploads/*path', '/uploads/a/my%20file.png')).toEqual({
      path: 'a/my file.png',
    });
    expect(matchStrapiRoutePath('/uploads/*path', '/uploads')).toEqual({ path: '' });
    expect(matchStrapiRoutePath('/uploads/*path', '/other/a')).toBeNull();
  });

  it('enforces deterministic specificity precedence regardless of registration order', () => {
    const registry = createRouteRegistry();
    const noop: Modules.Http.HttpMiddleware = () => undefined;

    // Register from LEAST specific to MOST specific to prove insertion order cannot hijack
    registry.add({ method: 'ALL', path: '/items/*rest', handler: noop });
    registry.add({ method: 'GET', path: '/items/*rest', handler: noop });
    registry.add({ method: 'GET', path: '/items/:id?', handler: noop });
    registry.add({ method: 'GET', path: '/items/:id', handler: noop });
    registry.add({ method: 'GET', path: '/items/v:version', handler: noop });
    registry.add({ method: 'GET', path: '/items/v1', handler: noop });
    registry.add({ method: 'ALL', path: '/items', handler: noop });
    registry.add({ method: 'GET', path: '/items', handler: noop });

    // static (5) > mixed (4) > :param (3) > :param? (2) > * (1)
    expect(registry.match('GET', '/items/v1')?.path).toBe('/items/v1');
    expect(registry.match('GET', '/items/v2')?.path).toBe('/items/v:version');
    expect(registry.match('GET', '/items/v2')?.params).toEqual({ version: '2' });
    expect(registry.match('GET', '/items/42')?.path).toBe('/items/:id');
    expect(registry.match('GET', '/items/42/nested')?.path).toBe('/items/*rest');
    expect(registry.match('GET', '/items/42/nested')?.params).toEqual({ rest: '42/nested' });

    // Exact segment count beats trailing optional & trailing wildcard; specific method beats ALL
    expect(registry.match('GET', '/items')?.path).toBe('/items');
    expect(registry.match('GET', '/items')?.entry?.method).toBe('GET');
    expect(registry.match('POST', '/items')?.entry?.method).toBe('ALL');
  });

  it('auto-matches HEAD to GET and returns allowedMethods for 405 Method Not Allowed', () => {
    const registry = createRouteRegistry();
    const noop: Modules.Http.HttpMiddleware = () => undefined;

    registry.add({ method: 'GET', path: '/articles/:id', handler: noop });
    registry.add({ method: 'POST', path: '/articles/:id', handler: noop });

    // HEAD auto-matches GET
    const headMatch = registry.match('HEAD', '/articles/10');
    expect(headMatch?.matched).toBe(true);
    expect(headMatch?.entry?.method).toBe('GET');
    expect(headMatch?.params).toEqual({ id: '10' });

    // DELETE returns matched=false with allowedMethods including GET, HEAD, POST
    const deleteMatch = registry.match('DELETE', '/articles/10');
    expect(deleteMatch?.matched).toBe(false);
    expect(deleteMatch?.allowedMethods).toEqual(['GET', 'HEAD', 'POST']);

    // Explicit HEAD route beats GET auto-match
    registry.add({ method: 'HEAD', path: '/articles/:id', handler: noop });
    const explicitHead = registry.match('HEAD', '/articles/10');
    expect(explicitHead?.matched).toBe(true);
    expect(explicitHead?.entry?.method).toBe('HEAD');
  });

  it('supports parameterized middleware scopes matching exact and longer sub-paths', () => {
    expect(
      matchScope(
        '/content-manager/collection-types/:model',
        '/content-manager/collection-types/api::article.article'
      )
    ).toEqual({ model: 'api::article.article' });

    expect(
      matchScope(
        '/content-manager/collection-types/:model',
        '/content-manager/collection-types/api::article.article/doc123'
      )
    ).toEqual({ model: 'api::article.article' });

    expect(
      matchScope('/content-manager/collection-types/:model', '/content-manager/collection-types')
    ).toBeNull();

    expect(
      matchScope('/content-type-builder/content-types/:uid?', '/content-type-builder/content-types')
    ).toEqual({});

    expect(
      matchScope(
        '/content-type-builder/content-types/:uid?',
        '/content-type-builder/content-types/api::article.article/actions'
      )
    ).toEqual({ uid: 'api::article.article' });

    // Respects segment boundaries (does not match /v60 for scope /v6)
    expect(matchScope('/v6', '/v6')).toEqual({});
    expect(matchScope('/v6', '/v6/ping')).toEqual({});
    expect(matchScope('/v6', '/v60/ping')).toBeNull();
  });

  it('replaces routes in-place with proper prefix normalization without duplicating entries', () => {
    const registry = createRouteRegistry();
    const v1: Modules.Http.HttpMiddleware = () => undefined;
    const v2: Modules.Http.HttpMiddleware = () => undefined;

    registry.add({
      method: 'GET',
      prefix: '/api',
      path: '/articles/:id',
      info: { apiName: 'article' },
      handler: v1,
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

    // Replace using unprefixed target path + prefixed replacement
    registry.replace('GET', '/articles/:id', {
      method: 'GET',
      prefix: '/api',
      path: '/articles/:id',
      info: { apiName: 'article' },
      handler: v2,
    });

    expect(registry.list()).toHaveLength(1);
    expect(registry.match('GET', '/api/articles/5')?.entry?.handler).toBe(v2);

    // Replace using full normalized path with trailing slash
    registry.replace('GET', '/api//articles/:id/', {
      method: 'GET',
      path: '/api/articles/:id',
      handler: v1,
    });

    expect(registry.list()).toHaveLength(1);
    expect(registry.match('GET', '/api/articles/5')?.entry?.handler).toBe(v1);
  });
});

describe('Unified Server Pipeline, Web Standards Interop & HttpContext', () => {
  it('runs global middlewares for ALL routes (including /_health), supports post-next() after Response returns, streaming ReadableStream, Set-Cookie append, HEAD/405, and replaceRoute', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);
    (strapi as any).server = server;

    // Global onion middleware runs for every route including /_health
    server.use(async (ctx, next) => {
      ctx.state.globalRan = true;
      await next();
      ctx.set('x-global-after', `status:${ctx.status}`);
    });

    // Pattern-scoped middleware via server.use(pattern, fn)
    server.use('/v6/:tenant', async (ctx, next) => {
      ctx.state.tenantFromScope = ctx.params.tenant;
      ctx.set('x-tenant', ctx.params.tenant);
      return next();
    });

    // Legacy router.use(pattern, fn) shim (used by i18n & review-workflows)
    server.router.use('/content-manager/collection-types/:model', async (ctx, next) => {
      ctx.set('x-cm-model', ctx.params.model);
      return next();
    });

    server.routes([
      {
        method: 'GET',
        path: '/v6/:tenant/ping/:name',
        handler(ctx) {
          const activeCtx = requestCtx.get();
          ctx.body = {
            tenant: ctx.params.tenant,
            scopeTenant: ctx.state.tenantFromScope,
            pong: ctx.params.name,
            alsGlobal: activeCtx?.state?.globalRan,
          };
        },
        config: { auth: false },
      },
      {
        method: 'GET',
        path: '/content-manager/collection-types/:model/:id',
        handler(ctx) {
          ctx.body = { model: ctx.params.model, id: ctx.params.id };
        },
        config: { auth: false },
      },
      {
        method: 'GET',
        path: '/web-response',
        handler(ctx) {
          // Pre-existing cookie on ctx MUST be preserved when Response also has Set-Cookie
          ctx.cookies.set('from_ctx', 'zero', { path: '/' });
          const headers = new Headers({ 'content-type': 'application/json' });
          headers.append('set-cookie', 'a=1; Path=/; HttpOnly');
          headers.append('set-cookie', 'b=2; Path=/; SameSite=Lax');
          return new Response(JSON.stringify({ ok: true }), { status: 201, headers });
        },
        config: { auth: false },
      },
      {
        method: 'GET',
        path: '/web-redirect',
        handler() {
          return new Response(null, { status: 302, headers: { location: '/target' } });
        },
        config: { auth: false },
      },
      {
        method: 'GET',
        path: '/web-created-empty',
        handler() {
          return new Response(null, { status: 201 });
        },
        config: { auth: false },
      },
      {
        method: 'GET',
        path: '/sse',
        handler() {
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('data: chunk1\n\n'));
              controller.enqueue(encoder.encode('data: chunk2\n\n'));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              'content-type': 'text/event-stream',
              'cache-control': 'no-cache',
            },
          });
        },
        config: { auth: false },
      },
      {
        method: 'GET',
        path: '/session-separation',
        handler(ctx) {
          ctx.session = { cookieSession: true };
          ctx.state.session = { adminSessionId: 'adm-1' };
          ctx.body = {
            topLevel: ctx.session,
            stateLevel: ctx.state.session,
          };
        },
        config: { auth: false },
      },
    ]);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.httpServer.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      // /_health runs inside unified pipeline (global middleware applies!)
      const health = await fetch(`${base}/_health`);
      expect(health.status).toBe(204);
      expect(health.headers.get('strapi')).toBe('You are so French!');
      expect(health.headers.get('x-global-after')).toBe('status:204');

      // Parameterized middleware scope + ALS
      const ping = await fetch(`${base}/v6/acme/ping/ben`);
      expect(ping.status).toBe(200);
      expect(ping.headers.get('x-tenant')).toBe('acme');
      expect(ping.headers.get('x-global-after')).toBe('status:200');
      await expect(ping.json()).resolves.toEqual({
        tenant: 'acme',
        scopeTenant: 'acme',
        pong: 'ben',
        alsGlobal: true,
      });
      expect(requestCtx.get()).toBeUndefined();

      // Deprecated router.use(pattern, fn) shim works with parameterized scopes
      const cm = await fetch(`${base}/content-manager/collection-types/api::article.article/99`);
      expect(cm.status).toBe(200);
      expect(cm.headers.get('x-cm-model')).toBe('api::article.article');
      await expect(cm.json()).resolves.toEqual({ model: 'api::article.article', id: '99' });

      // Web Response return: post-next() header applied + multi-value Set-Cookie appended without overwriting
      const webRes = await fetch(`${base}/web-response`);
      expect(webRes.status).toBe(201);
      expect(webRes.headers.get('x-global-after')).toBe('status:201');
      await expect(webRes.json()).resolves.toEqual({ ok: true });
      const cookies = webRes.headers.getSetCookie();
      expect(cookies).toHaveLength(3);
      expect(cookies[0]).toContain('from_ctx=zero');
      expect(cookies[1]).toContain('a=1');
      expect(cookies[2]).toContain('b=2');

      // 302 & 201 with null body preserve status (Koa does not coerce to 204)
      const redir = await fetch(`${base}/web-redirect`, { redirect: 'manual' });
      expect(redir.status).toBe(302);
      expect(redir.headers.get('location')).toBe('/target');

      const createdEmpty = await fetch(`${base}/web-created-empty`);
      expect(createdEmpty.status).toBe(201);

      // Streaming ReadableStream (SSE)
      const sse = await fetch(`${base}/sse`);
      expect(sse.status).toBe(200);
      expect(sse.headers.get('content-type')).toContain('text/event-stream');
      await expect(sse.text()).resolves.toBe('data: chunk1\n\ndata: chunk2\n\n');

      // HEAD auto-matches GET (empty body, 200 status)
      const headRes = await fetch(`${base}/v6/acme/ping/ben`, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      await expect(headRes.text()).resolves.toBe('');

      // 405 Method Not Allowed + Allow header
      const methodNotAllowed = await fetch(`${base}/web-response`, { method: 'DELETE' });
      expect(methodNotAllowed.status).toBe(405);
      expect(methodNotAllowed.headers.get('allow')).toBe('GET, HEAD');

      // Malformed % sequence returns 400 Bad Request
      const badParam = await fetch(`${base}/v6/acme/ping/%E0%A4%A`);
      expect(badParam.status).toBe(400);

      // ctx.session vs ctx.state.session are distinct
      const sessionRes = await fetch(`${base}/session-separation`);
      await expect(sessionRes.json()).resolves.toEqual({
        topLevel: { cookieSession: true },
        stateLevel: { adminSessionId: 'adm-1' },
      });

      // replaceRoute() updates live without restarting or duplicating listRoutes()
      const countBefore = server.listRoutes().length;
      server.replaceRoute('GET', '/v6/:tenant/ping/:name', {
        method: 'GET',
        path: '/v6/:tenant/ping/:name',
        handler(ctx) {
          ctx.body = { pong: `${ctx.params.name}-v2` };
        },
        info: {},
        config: { auth: false },
      });
      expect(server.listRoutes().length).toBe(countBefore);
      await expect((await fetch(`${base}/v6/acme/ping/ben`)).json()).resolves.toEqual({
        pong: 'ben-v2',
      });

      // Unified listRoutes() includes /_health and custom routes
      expect(server.listRoutes().map((r) => `${r.method} ${r.path}`)).toEqual(
        expect.arrayContaining(['ALL /_health', 'GET /v6/:tenant/ping/:name'])
      );
    } finally {
      await server.destroy();
    }
  });

  it('supports fromFetchHandler() with automatic rawBody: true and throws explicit error when ctx.toWebRequest() is called after strapi::body consumed stream', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);
    (strapi as any).server = server;

    server.use(errorMiddleware({}, { strapi }));
    server.use(bodyMiddleware({}, { strapi }));

    server.routes([
      {
        method: 'POST',
        path: '/mcp',
        handler: fromFetchHandler(async (request, meta) => {
          const rawText = await request.text();
          return new Response(
            JSON.stringify({
              method: request.method,
              rawText,
              hasStrapi: meta.strapi === strapi,
              params: meta.params,
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          );
        }),
        config: { auth: false },
      },
      {
        method: 'POST',
        path: '/parsed-then-web',
        handler(ctx) {
          // strapi::body already consumed the stream -> MUST throw an explicit error pointing to rawBody: true
          ctx.toWebRequest();
          ctx.body = { shouldNotReach: true };
        },
        config: { auth: false },
      },
      {
        method: 'GET',
        path: '/get-web-request',
        handler(ctx) {
          const req1 = ctx.toWebRequest();
          const req2 = ctx.toWebRequest();
          ctx.body = {
            memoized: req1 === req2,
            method: req1.method,
            basePath: ctx.basePath,
            hasSignal: ctx.signal instanceof AbortSignal,
          };
        },
        config: { auth: false },
      },
    ]);

    // Verify fromFetchHandler auto-enabled config.rawBody = true on the registered route
    expect(server.matchRoute('POST', '/mcp')?.route?.config?.rawBody).toBe(true);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.httpServer.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      // fromFetchHandler reads raw request body stream cleanly
      const mcp = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'ping' }),
      });
      expect(mcp.status).toBe(200);
      await expect(mcp.json()).resolves.toEqual({
        method: 'POST',
        rawText: JSON.stringify({ jsonrpc: '2.0', method: 'ping' }),
        hasStrapi: true,
        params: {},
      });

      // Calling ctx.toWebRequest() after strapi::body consumed stream throws explicit error
      let capturedError: Error | undefined;
      (strapi.log.error as ReturnType<typeof vi.fn>).mockImplementation((err: Error) => {
        capturedError = err;
      });
      const consumed = await fetch(`${base}/parsed-then-web`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hello: 'world' }),
      });
      expect(consumed.status).toBe(500);
      expect(capturedError?.message).toMatch(/rawBody: true/);

      // GET route can still call memoized ctx.toWebRequest() even when strapi::body ran
      const getWeb = await fetch(`${base}/get-web-request`);
      expect(getWeb.status).toBe(200);
      await expect(getWeb.json()).resolves.toEqual({
        memoized: true,
        method: 'GET',
        basePath: '',
        hasSignal: true,
      });
    } finally {
      await server.destroy();
    }
  });

  it('streams Response.body via Readable.fromWeb, disables compression for SSE, cancels body on 204/HEAD, and destroys unpiped streams on error', async () => {
    // 1. Verify Readable.fromWeb + compress=false for text/event-stream
    const ctx: any = {
      method: 'GET',
      headers: {} as Record<string, string | string[]>,
      status: 404,
      body: undefined,
      set(k: string, v: string) {
        this.headers[k.toLowerCase()] = v;
      },
      append(k: string, v: string) {
        const key = k.toLowerCase();
        const prev = this.headers[key];
        this.headers[key] = prev ? [...(Array.isArray(prev) ? prev : [prev]), v] : [v];
      },
    };

    const sseStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: hi\n\n'));
        controller.close();
      },
    });
    await applyWebResponseToContext(
      ctx,
      new Response(sseStream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    );
    expect(ctx.body).toBeInstanceOf(Readable);
    expect(ctx.compress).toBe(false);
    expect(ctx.status).toBe(200);
    (ctx.body as Readable).destroy();

    // 2. Verify 204/HEAD cancels response.body and sets ctx.body = null
    let cancelled = false;
    const cancellable = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    const headCtx: any = {
      method: 'HEAD',
      headers: {} as Record<string, string>,
      status: 404,
      body: undefined,
      set(k: string, v: string) {
        this.headers[k.toLowerCase()] = v;
      },
      append() {},
    };
    await applyWebResponseToContext(
      headCtx,
      new Response(cancellable, { status: 200, headers: { 'content-length': '123' } })
    );
    expect(cancelled).toBe(true);
    expect(headCtx.body).toBeNull();
    expect(headCtx.headers['content-length']).toBe('123');
    expect(headCtx.status).toBe(200);

    // 3. Verify error middleware destroys unpiped Readable stream on ctx.body when catching
    const leakStream = new Readable({ read() {} });
    const mockStrapi = createMockStrapi();
    const prevGlobalStrapi = (global as any).strapi;
    (global as any).strapi = mockStrapi;
    try {
      const mw = errorMiddleware({}, { strapi: mockStrapi });
      const errCtx: any = {
        body: leakStream,
        status: 200,
        response: { _explicitStatus: true },
      };
      await mw(errCtx, async () => {
        throw new Error('boom after stream created');
      });
      expect(leakStream.destroyed).toBe(true);
      expect(errCtx.status).toBe(500);
    } finally {
      (global as any).strapi = prevGlobalStrapi;
    }
  });

  it('supports server.proxy.trust and warns when deprecated server.proxy.koa is used', async () => {
    const trustedStrapi = createMockStrapi({
      configValues: { 'server.proxy.trust': true },
    });
    const trustedServer = createServer(trustedStrapi);
    try {
      expect(trustedServer.app.proxy).toBe(true);
      expect(trustedStrapi.log.warn).not.toHaveBeenCalled();
    } finally {
      await trustedServer.destroy();
    }

    const legacyStrapi = createMockStrapi({
      configValues: { 'server.proxy.koa': true },
    });
    const legacyServer = createServer(legacyStrapi);
    try {
      expect(legacyServer.app.proxy).toBe(true);
      expect(legacyStrapi.log.warn).toHaveBeenCalledWith(
        expect.stringContaining('`server.proxy.koa` is deprecated')
      );
    } finally {
      await legacyServer.destroy();
    }
  });

  it('createPolicyContext preserves prototype getters via Object.create and supports is("http") alongside is("koa")', () => {
    const proto = {
      get path() {
        return '/api/articles';
      },
      getHeader(name: string) {
        return `hdr:${name}`;
      },
    };
    const ctx = Object.create(proto);
    ctx.state = { user: { id: 1 } };

    const policyCtx = policyUtils.createPolicyContext('http', ctx);
    expect(policyCtx.type).toBe('http');
    expect(policyCtx.is('http')).toBe(true);
    expect(policyCtx.is('koa')).toBe(true);
    expect(policyCtx.is('graphql')).toBe(false);
    expect(policyCtx.path).toBe('/api/articles');
    expect(policyCtx.getHeader('x-test')).toBe('hdr:x-test');
    expect(policyCtx.state).toEqual({ user: { id: 1 } });

    const gqlPolicyCtx = policyUtils.createPolicyContext('graphql', ctx);
    expect(gqlPolicyCtx.is('graphql')).toBe(true);
    expect(gqlPolicyCtx.is('http')).toBe(false);
    expect(gqlPolicyCtx.is('koa')).toBe(false);
  });
});

describe('Koa-free conformance suite (RouteRegistry + Standalone HttpContext)', () => {
  it('executes full HTTP lifecycle with qs query, RFC 6265 cookies (ms maxAge), Strapi error helpers, Web Response returns, fromFetchHandler, HEAD, and 405 without Koa', async () => {
    const registry = createRouteRegistry();

    registry.use('/api/:tenant', async (ctx, next) => {
      ctx.set('x-scope-tenant', ctx.params.tenant);
      await next();
    });

    registry.add({
      method: 'GET',
      path: '/api/:tenant/articles',
      handler(ctx) {
        const alsCtx = requestCtx.get();
        ctx.cookies.set('sid', 'tok123', {
          maxAge: 60_000, // 60 seconds in ms (v5 semantics)
          httpOnly: true,
          sameSite: 'lax',
          path: '/',
        });
        ctx.status = 200;
        ctx.body = {
          tenant: ctx.params.tenant,
          filters: ctx.query.filters,
          incomingCookie: ctx.cookies.get('pref'),
          alsMatches: alsCtx === ctx,
        };
      },
    });

    registry.add({
      method: 'GET',
      path: '/api/:tenant/unauthorized',
      handler(ctx) {
        ctx.unauthorized('Missing token');
      },
    });

    registry.add({
      method: 'POST',
      path: '/api/:tenant/fetch',
      handler: fromFetchHandler(async (req, meta) => {
        const text = await req.text();
        return new Response(JSON.stringify({ tenant: meta.params.tenant, text }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }),
    });

    // 1. Nested qs query + cookie reading + millisecond maxAge cookie writing + ALS
    const res = await executeStandaloneRequest(
      registry,
      new Request(
        'https://example.com/api/acme/articles?filters[title][$eq]=hello&populate[0]=author',
        {
          headers: { cookie: 'pref=dark' },
        }
      ),
      {
        globalMiddlewares: [
          async (ctx, next) => {
            await next();
            ctx.set('x-outer', 'ran');
          },
        ],
      }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('x-scope-tenant')).toBe('acme');
    expect(res.headers.get('x-outer')).toBe('ran');
    const setCookie = res.headers.getSetCookie();
    expect(setCookie).toHaveLength(1);
    expect(setCookie[0]).toContain('sid=tok123');
    expect(setCookie[0]).toContain('Max-Age=60');
    expect(setCookie[0]).toContain('HttpOnly');
    expect(setCookie[0]).toContain('SameSite=Lax');
    await expect(res.json()).resolves.toEqual({
      tenant: 'acme',
      filters: { title: { $eq: 'hello' } },
      incomingCookie: 'dark',
      alsMatches: true,
    });

    // 2. Strapi error helper
    const unauth = await executeStandaloneRequest(
      registry,
      new Request('https://example.com/api/acme/unauthorized')
    );
    expect(unauth.status).toBe(401);
    await expect(unauth.json()).resolves.toMatchObject({
      data: null,
      error: { status: 401, name: 'UnauthorizedError', message: 'Missing token' },
    });

    // 3. fromFetchHandler works Koa-free
    const fetchRes = await executeStandaloneRequest(
      registry,
      new Request('https://example.com/api/acme/fetch', {
        method: 'POST',
        body: 'raw-payload',
      })
    );
    expect(fetchRes.status).toBe(201);
    await expect(fetchRes.json()).resolves.toEqual({ tenant: 'acme', text: 'raw-payload' });

    // 4. HEAD auto-matches GET with empty body
    const headRes = await executeStandaloneRequest(
      registry,
      new Request('https://example.com/api/acme/articles', { method: 'HEAD' })
    );
    expect(headRes.status).toBe(200);
    await expect(headRes.text()).resolves.toBe('');

    // 5. 405 Method Not Allowed + Allow header
    const notAllowed = await executeStandaloneRequest(
      registry,
      new Request('https://example.com/api/acme/articles', { method: 'DELETE' })
    );
    expect(notAllowed.status).toBe(405);
    expect(notAllowed.headers.get('allow')).toBe('GET, HEAD');

    // 6. Malformed % parameter emits 400 Bad Request
    const malformed = await executeStandaloneRequest(
      registry,
      new Request('https://example.com/api/%E0%A4%A/articles')
    );
    expect(malformed.status).toBe(400);

    // 7. Standalone HttpContext RFC 6265 cookie validation
    const standaloneCtx = createStandaloneHttpContext({
      request: new Request('https://example.com/test'),
    });
    expect(() => standaloneCtx.cookies.set('bad name;', '1')).toThrow(TypeError);
    expect(() => standaloneCtx.cookies.set('ok', 'bad\r\nvalue')).toThrow(TypeError);
  });
});
