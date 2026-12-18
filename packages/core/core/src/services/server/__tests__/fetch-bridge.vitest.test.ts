import { Readable } from 'node:stream';
import { describe, it, expect, vi } from 'vitest';
import Router from '@koa/router';
import { koaBody } from 'koa-body';

import createKoaApp from '../koa';
import {
  createKoaFetchHandler,
  normalizeBasePath,
  rewriteRequestBasePath,
  stripBasePathFromPathname,
} from '../fetch-bridge';

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const createTestApp = () => {
  const app = createKoaApp({
    proxy: false,
    proxyIpHeader: 'X-Forwarded-For',
    maxIpsCount: 0,
    keys: ['test-key'],
  });
  const router = new Router();

  router.all('/_health', (ctx) => {
    ctx.set('strapi', 'You are so French!');
    ctx.status = 204;
  });

  router.get('/hello/:name', (ctx) => {
    ctx.status = 200;
    ctx.body = {
      name: ctx.params.name,
      greeting: ctx.query.greeting ?? 'hi',
      customHeader: ctx.get('x-custom'),
    };
  });

  router.post('/echo', koaBody(), (ctx) => {
    ctx.status = 201;
    ctx.body = {
      received: ctx.request.body,
      contentType: ctx.get('content-type'),
    };
  });

  router.get('/cookies', (ctx) => {
    ctx.append('Set-Cookie', 'a=1; Path=/; HttpOnly');
    ctx.append('Set-Cookie', 'b=2; Path=/; SameSite=Lax');
    ctx.body = { ok: true };
  });

  router.get('/stream', (ctx) => {
    ctx.type = 'text/plain';
    ctx.body = Readable.from(['chunk-1:', 'chunk-2:', 'chunk-3']);
  });

  router.get('/not-modified', (ctx) => {
    ctx.status = 304;
  });

  router.get('/switching-protocols', (ctx) => {
    ctx.status = 101;
  });

  router.get('/abort-check', async (ctx) => {
    const aborted = await new Promise<boolean>((resolve) => {
      if (ctx.req.aborted) {
        resolve(true);
        return;
      }
      ctx.req.once('aborted', () => resolve(true));
      setTimeout(() => resolve(false), 50);
    });
    ctx.body = { aborted };
  });

  // Mimics upload SSE & MCP streaming handlers (`ctx.respond = false`, writeHead + flushHeaders + write + end)
  router.get('/sse', async (ctx) => {
    ctx.respond = false;
    ctx.res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    });
    ctx.res.flushHeaders();
    ctx.res.write('event: progress\ndata: {"step":1}\n\n');
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    ctx.res.write('event: done\ndata: {"step":2}\n\n');
    ctx.res.end();
  });

  // Mimics MCP `handleMethodNotAllowed` (`ctx.respond = false`, setHeader + writeHead + end)
  router.get('/raw-jsonrpc-405', (ctx) => {
    ctx.respond = false;
    ctx.res.setHeader('Allow', 'POST');
    ctx.res.writeHead(405, { 'Content-Type': 'application/json' });
    ctx.res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000 } }));
  });

  // Verifies buffer reuse safety when a Node handler mutates a Buffer after `res.write(buf)`
  router.get('/buffer-reuse', (ctx) => {
    ctx.respond = false;
    ctx.res.writeHead(200, { 'Content-Type': 'text/plain' });
    const shared = Buffer.from('AAAA');
    ctx.res.write(shared);
    shared.fill('B');
    ctx.res.write(shared);
    ctx.res.end();
  });

  router.get('/client-ip', (ctx) => {
    ctx.body = {
      ip: ctx.ip,
      remoteAddress: ctx.req.socket?.remoteAddress ?? null,
      encrypted: ctx.secure,
    };
  });

  app.use(router.routes()).use(router.allowedMethods());
  return app;
};

describe('createKoaFetchHandler (transitional Fetch -> Koa bridge)', () => {
  it('handles 204 No Content health check with custom headers and null body', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(new Request('http://localhost:1337/_health'));

    expect(res.status).toBe(204);
    expect(res.headers.get('strapi')).toBe('You are so French!');
    expect(res.body).toBeNull();
  });

  it('forwards path params, query string, and request headers', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(
      new Request('http://localhost:1337/hello/strapi?greeting=bonjour', {
        headers: { 'x-custom': 'fetch-bridge' },
      })
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      name: 'strapi',
      greeting: 'bonjour',
      customHeader: 'fetch-bridge',
    });
  });

  it('streams POST request bodies into koa-body and returns JSON responses', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(
      new Request('http://localhost:1337/echo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Hello v6', count: 3 }),
      })
    );

    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({
      received: { title: 'Hello v6', count: 3 },
      contentType: 'application/json',
    });
  });

  it('preserves multiple Set-Cookie headers', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(new Request('http://localhost:1337/cookies'));

    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toEqual([
      'a=1; Path=/; HttpOnly',
      'b=2; Path=/; SameSite=Lax',
    ]);
  });

  it('streams Node Readable response bodies to Web Fetch ReadableStream', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(new Request('http://localhost:1337/stream'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    await expect(res.text()).resolves.toBe('chunk-1:chunk-2:chunk-3');
  });

  it('applies real streaming backpressure by holding _write callback until consumer pulls', async () => {
    const app = createKoaApp({
      proxy: false,
      proxyIpHeader: 'X-Forwarded-For',
      maxIpsCount: 0,
      keys: ['test-key'],
    });

    let firstWriteAcked = false;
    let secondWriteAcked = false;
    let resRef: import('node:http').ServerResponse | null = null;

    app.use((ctx) => {
      ctx.respond = false;
      resRef = ctx.res;
      ctx.res.writeHead(200, { 'Content-Type': 'text/plain' });
      ctx.res.flushHeaders();
      ctx.res.write('chunk-1', () => {
        firstWriteAcked = true;
      });
    });

    const fetchHandler = createKoaFetchHandler(app);
    const res = await fetchHandler(new Request('http://localhost:1337/backpressure'));

    // Give microtasks/ticks a chance to run without any consumer reading the stream
    await delay(20);
    expect(firstWriteAcked).toBe(false);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    // Consumer pulls first chunk -> ReadableStream pull() fires and releases pendingWriteCallback
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(decoder.decode(first.value)).toBe('chunk-1');

    await delay(10);
    expect(firstWriteAcked).toBe(true);

    // Second write also pauses until pulled
    resRef!.write('chunk-2', () => {
      secondWriteAcked = true;
    });
    await delay(10);
    expect(secondWriteAcked).toBe(false);

    const second = await reader.read();
    expect(decoder.decode(second.value)).toBe('chunk-2');

    await delay(10);
    expect(secondWriteAcked).toBe(true);

    resRef!.end();
    const end = await reader.read();
    expect(end.done).toBe(true);
  });

  it('omits body for HEAD requests and 304 Not Modified responses', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const headRes = await fetchHandler(
      new Request('http://localhost:1337/hello/world', { method: 'HEAD' })
    );
    expect(headRes.status).toBe(200);
    expect(headRes.body).toBeNull();

    const notModifiedRes = await fetchHandler(new Request('http://localhost:1337/not-modified'));
    expect(notModifiedRes.status).toBe(304);
    expect(notModifiedRes.body).toBeNull();
  });

  it('guards HTTP 101 Switching Protocols instead of throwing RangeError from new Response()', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    await expect(
      fetchHandler(new Request('http://localhost:1337/switching-protocols'))
    ).rejects.toThrow(/HTTP 101 Switching Protocols is not supported/);
  });

  it('short-circuits pre-aborted Request signals before invoking Koa and rejects with AbortError', async () => {
    const middlewareSpy = vi.fn((ctx) => {
      ctx.body = { ok: true };
    });

    const app = createKoaApp({
      proxy: false,
      proxyIpHeader: 'X-Forwarded-For',
      maxIpsCount: 0,
      keys: ['test-key'],
    });
    app.use(middlewareSpy);

    const fetchHandler = createKoaFetchHandler(app);
    const controller = new AbortController();
    controller.abort();

    await expect(
      fetchHandler(new Request('http://localhost:1337/never-runs', { signal: controller.signal }))
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(middlewareSpy).not.toHaveBeenCalled();

    // Custom abort reason is preserved
    const customController = new AbortController();
    const customReason = new Error('client disconnected early');
    customController.abort(customReason);

    await expect(
      fetchHandler(
        new Request('http://localhost:1337/never-runs', { signal: customController.signal })
      )
    ).rejects.toBe(customReason);

    expect(middlewareSpy).not.toHaveBeenCalled();
  });

  it('propagates mid-flight Request AbortSignal to req.destroy(), socket, and res, and rejects with AbortError', async () => {
    const app = createKoaApp({
      proxy: false,
      proxyIpHeader: 'X-Forwarded-For',
      maxIpsCount: 0,
      keys: ['test-key'],
    });

    let observedReqAborted = false;
    let observedReqDestroyed = false;
    let observedResClose = false;
    let observedDestroyedBeforeEnd = false;
    let observedSocketDestroyed = false;

    app.use(async (ctx) => {
      await new Promise<void>((resolve) => {
        ctx.req.once('aborted', () => {
          observedReqAborted = ctx.req.aborted;
        });
        ctx.res.once('close', () => {
          observedReqDestroyed = ctx.req.destroyed;
          observedResClose = true;
          observedDestroyedBeforeEnd = Boolean(ctx.res.destroyed && !ctx.res.writableEnded);
          observedSocketDestroyed = Boolean(ctx.req.socket?.destroyed);
          resolve();
        });
        setTimeout(resolve, 200);
      });
    });

    const fetchHandler = createKoaFetchHandler(app);
    const controller = new AbortController();

    const resPromise = fetchHandler(
      new Request('http://localhost:1337/abort-check', { signal: controller.signal })
    );
    setTimeout(() => controller.abort(), 10);

    await expect(resPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(observedReqAborted).toBe(true);
    expect(observedReqDestroyed).toBe(true);
    expect(observedResClose).toBe(true);
    expect(observedDestroyedBeforeEnd).toBe(true);
    expect(observedSocketDestroyed).toBe(true);
  });

  it('aborts and destroys req when the consumer cancels the response ReadableStream', async () => {
    const app = createKoaApp({
      proxy: false,
      proxyIpHeader: 'X-Forwarded-For',
      maxIpsCount: 0,
      keys: ['test-key'],
    });

    let reqAborted = false;
    let reqDestroyed = false;

    app.use((ctx) => {
      ctx.respond = false;
      ctx.req.once('aborted', () => {
        reqAborted = true;
      });
      ctx.req.once('close', () => {
        reqDestroyed = ctx.req.destroyed;
      });
      ctx.res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      ctx.res.flushHeaders();
      ctx.res.write('data: hello\n\n');
    });

    const fetchHandler = createKoaFetchHandler(app);
    const res = await fetchHandler(new Request('http://localhost:1337/sse-cancel'));

    await res.body!.cancel();
    await delay(10);

    expect(reqAborted).toBe(true);
    expect(reqDestroyed).toBe(true);
  });

  it('closes or errors a live ReadableStream when socket.destroy() is called post-headersSent', async () => {
    const app = createKoaApp({
      proxy: false,
      proxyIpHeader: 'X-Forwarded-For',
      maxIpsCount: 0,
      keys: ['test-key'],
    });

    app.use((ctx) => {
      ctx.respond = false;
      ctx.res.writeHead(200, { 'Content-Type': 'text/plain' });
      ctx.res.flushHeaders();
      ctx.res.write('partial-');
      setTimeout(() => {
        ctx.req.socket.destroy();
      }, 15);
    });

    const fetchHandler = createKoaFetchHandler(app);
    const res = await fetchHandler(new Request('http://localhost:1337/socket-close'));

    // Without socket-destroy wiring, `res.text()` would hang forever
    await expect(res.text()).resolves.toBe('partial-');
  });

  it('transitions req.complete to true after body end and emits res close only once in _final()', async () => {
    const app = createKoaApp({
      proxy: false,
      proxyIpHeader: 'X-Forwarded-For',
      maxIpsCount: 0,
      keys: ['test-key'],
    });

    let completeBeforeRead = true;
    let completeAfterRead = false;
    let resCloseCount = 0;

    app.use(async (ctx) => {
      ctx.res.on('close', () => {
        resCloseCount += 1;
      });
      completeBeforeRead = ctx.req.complete;
      const chunks: Buffer[] = [];
      for await (const chunk of ctx.req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      completeAfterRead = ctx.req.complete;
      ctx.body = { received: Buffer.concat(chunks).toString('utf8') };
    });

    const fetchHandler = createKoaFetchHandler(app);
    const res = await fetchHandler(
      new Request('http://localhost:1337/upload', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: 'payload-data',
      })
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ received: 'payload-data' });

    // Wait a tick to ensure no second microtask 'close' fires
    await delay(10);
    expect(completeBeforeRead).toBe(false);
    expect(completeAfterRead).toBe(true);
    expect(resCloseCount).toBe(1);
  });

  it('validates basePath (rejecting traversal and malformed paths) and fails closed with 404 on non-matching paths', async () => {
    expect(normalizeBasePath(undefined)).toBe('');
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('cms/')).toBe('/cms');
    expect(normalizeBasePath('/cms/v1/')).toBe('/cms/v1');

    // Reject traversal and malformed paths at creation/normalization time
    expect(() => normalizeBasePath('/cms/../admin')).toThrow(/traversal/i);
    expect(() => normalizeBasePath('../cms')).toThrow(/traversal/i);
    expect(() => normalizeBasePath('/cms/%2e%2e/admin')).toThrow(/traversal/i);
    expect(() => normalizeBasePath('/cms/.')).toThrow(/traversal/i);
    expect(() => normalizeBasePath('//evil.com')).toThrow(/duplicate slashes/i);
    expect(() => normalizeBasePath('/cms?foo=1')).toThrow(/clean URL pathname/i);
    expect(() => normalizeBasePath('/cms#hash')).toThrow(/clean URL pathname/i);
    expect(() => normalizeBasePath('/cms\\sub')).toThrow(/clean URL pathname/i);
    expect(() => normalizeBasePath('/cms/%ZZ')).toThrow(/percent-encoding/i);
    expect(() => createKoaFetchHandler(createTestApp(), { basePath: '/cms/../secret' })).toThrow(
      /traversal/i
    );

    // Canonicalization & fail-closed stripping
    expect(stripBasePathFromPathname('//cms///hello//strapi', '/cms')).toEqual({
      matched: true,
      strippedPathname: '/hello/strapi',
    });
    expect(stripBasePathFromPathname('/cms', '/cms')).toEqual({
      matched: true,
      strippedPathname: '/',
    });
    expect(stripBasePathFromPathname('/cms-other/hello', '/cms')).toEqual({
      matched: false,
      strippedPathname: '/cms-other/hello',
    });
    expect(stripBasePathFromPathname('/hello/strapi', '/cms', false)).toEqual({
      matched: true,
      strippedPathname: '/hello/strapi',
    });

    // Mounted handler matches /cms/* (including canonicalized duplicate slashes) and fails closed with 404 otherwise
    const mountedHandler = createKoaFetchHandler(createTestApp(), { basePath: '/cms' });

    const okRes = await mountedHandler(
      new Request('http://localhost:1337//cms///hello/strapi?greeting=salut')
    );
    expect(okRes.status).toBe(200);
    await expect(okRes.json()).resolves.toEqual({
      name: 'strapi',
      greeting: 'salut',
      customHeader: '',
    });

    const missRes = await mountedHandler(new Request('http://localhost:1337/hello/strapi'));
    expect(missRes.status).toBe(404);
    expect(missRes.headers.get('content-type')).toBe('application/json');
    await expect(missRes.json()).resolves.toEqual({
      data: null,
      error: {
        status: 404,
        name: 'NotFoundError',
        message: 'Not Found',
        details: {},
      },
    });

    const prefixCollisionRes = await mountedHandler(
      new Request('http://localhost:1337/cms-other/hello/strapi')
    );
    expect(prefixCollisionRes.status).toBe(404);

    // Pre-stripping hosts (`stripBasePath: false`) do not require or strip basePath
    const preStrippedHandler = createKoaFetchHandler(createTestApp(), {
      basePath: '/cms',
      stripBasePath: false,
    });
    const preStrippedRes = await preStrippedHandler(
      new Request('http://localhost:1337/hello/strapi')
    );
    expect(preStrippedRes.status).toBe(200);
    await expect(preStrippedRes.json()).resolves.toEqual({
      name: 'strapi',
      greeting: 'hi',
      customHeader: '',
    });

    // rewriteRequestBasePath preserves query strings and bodies
    const rewritten = rewriteRequestBasePath(
      new Request('http://localhost/cms/api/articles?page=2', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true }),
      }),
      '/cms'
    );

    expect(new URL(rewritten.url).pathname).toBe('/api/articles');
    expect(new URL(rewritten.url).search).toBe('?page=2');
    await expect(rewritten.json()).resolves.toEqual({ ok: true });

    const rootMount = rewriteRequestBasePath(new Request('http://localhost/cms'), '/cms');
    expect(new URL(rootMount.url).pathname).toBe('/');
  });

  it('streams ctx.respond = false SSE responses with flushHeaders() and write()', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(new Request('http://localhost:1337/sse'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    await expect(res.text()).resolves.toBe(
      'event: progress\ndata: {"step":1}\n\nevent: done\ndata: {"step":2}\n\n'
    );
  });

  it('supports ctx.respond = false raw Node handlers (MCP JSON-RPC pattern)', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(new Request('http://localhost:1337/raw-jsonrpc-405'));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
    await expect(res.json()).resolves.toEqual({ jsonrpc: '2.0', error: { code: -32000 } });
  });

  it('copies written Buffers so caller buffer reuse does not corrupt streamed output', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(new Request('http://localhost:1337/buffer-reuse'));
    expect(res.status).toBe(200);
    await expect(res.text()).resolves.toBe('AAAABBBB');
  });

  it('defaults remoteAddress to empty string (never 127.0.0.1) and supports getClientInfo & socketInfo', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    // Default: no socketInfo, no getClientInfo -> empty remoteAddress (never '127.0.0.1')
    const defaultRes = await fetchHandler(new Request('http://localhost:1337/client-ip'));
    expect(defaultRes.status).toBe(200);
    await expect(defaultRes.json()).resolves.toEqual({
      ip: '',
      remoteAddress: '',
      encrypted: false,
    });

    // Explicit per-call socketInfo
    const socketRes = await fetchHandler(new Request('http://localhost:1337/client-ip'), {
      remoteAddress: '203.0.113.42',
      remoteFamily: 'IPv4',
      remotePort: 54321,
      encrypted: true,
    });
    expect(socketRes.status).toBe(200);
    await expect(socketRes.json()).resolves.toEqual({
      ip: '203.0.113.42',
      remoteAddress: '203.0.113.42',
      encrypted: true,
    });

    // Custom getClientInfo callback on createKoaFetchHandler
    const customClientInfoHandler = createKoaFetchHandler(createTestApp(), {
      getClientInfo: (req) => ({
        remoteAddress: req.headers.get('x-real-ip') ?? undefined,
        encrypted: req.headers.get('x-forwarded-proto') === 'https',
      }),
    });

    const clientInfoRes = await customClientInfoHandler(
      new Request('http://localhost:1337/client-ip', {
        headers: {
          'x-real-ip': '198.51.100.99',
          'x-forwarded-proto': 'https',
        },
      })
    );
    expect(clientInfoRes.status).toBe(200);
    await expect(clientInfoRes.json()).resolves.toEqual({
      ip: '198.51.100.99',
      remoteAddress: '198.51.100.99',
      encrypted: true,
    });
  });
});
