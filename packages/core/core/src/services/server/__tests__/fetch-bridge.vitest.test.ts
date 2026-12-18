import { Readable } from 'node:stream';
import { describe, it, expect } from 'vitest';
import Router from '@koa/router';
import { koaBody } from 'koa-body';

import createKoaApp from '../koa';
import { createKoaFetchHandler, normalizeBasePath, rewriteRequestBasePath } from '../fetch-bridge';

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
    ctx.body = { ip: ctx.ip, encrypted: ctx.secure };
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

  it('propagates Request AbortSignal to bridged req, socket, and res (client-disconnect compat)', async () => {
    const app = createKoaApp({
      proxy: false,
      proxyIpHeader: 'X-Forwarded-For',
      maxIpsCount: 0,
      keys: ['test-key'],
    });

    let observedReqAborted = false;
    let observedResClose = false;
    let observedDestroyedBeforeEnd = false;
    let observedSocketDestroyed = false;

    app.use(async (ctx) => {
      await new Promise<void>((resolve) => {
        ctx.req.once('aborted', () => {
          observedReqAborted = ctx.req.aborted;
        });
        ctx.res.once('close', () => {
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

    await resPromise;
    expect(observedReqAborted).toBe(true);
    expect(observedResClose).toBe(true);
    expect(observedDestroyedBeforeEnd).toBe(true);
    expect(observedSocketDestroyed).toBe(true);
  });

  it('strips basePath prefixes cleanly while preserving query strings and bodies', async () => {
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('cms/')).toBe('/cms');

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

  it('forwards real Node socket remoteAddress and encrypted metadata when supplied', async () => {
    const fetchHandler = createKoaFetchHandler(createTestApp());

    const res = await fetchHandler(new Request('http://localhost:1337/client-ip'), {
      remoteAddress: '203.0.113.42',
      remoteFamily: 'IPv4',
      remotePort: 54321,
      encrypted: true,
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ip: '203.0.113.42', encrypted: true });
  });
});
