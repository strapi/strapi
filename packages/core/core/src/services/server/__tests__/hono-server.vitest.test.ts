import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';
import Koa from 'koa';
import { koaBody } from 'koa-body';
import type { Core } from '@strapi/types';

import { createServer } from '../index';

const createMockStrapi = (configOverrides: Record<string, unknown> = {}) => {
  const configValues: Record<string, unknown> = {
    'server.proxy.koa': false,
    'server.proxy.ipHeader': 'X-Forwarded-For',
    'server.proxy.maxIpsCount': 0,
    'server.app.keys': ['test-key'],
    'server.host': '127.0.0.1',
    'server.port': 0,
    'server.http.serverOptions': {},
    'api.rest.prefix': '/api',
    ...configOverrides,
  };

  const strapi = {
    config: {
      get: vi.fn((key: string, defaultValue?: unknown) =>
        key in configValues ? configValues[key] : defaultValue
      ),
    },
    log: {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    },
    stopWithError: vi.fn(),
    get: vi.fn(() => ({
      authenticate: vi.fn((_ctx: unknown, next: () => Promise<void>) => next()),
      verify: vi.fn(),
      resolve: vi.fn(() => []),
    })),
  };

  return strapi as unknown as Core.Strapi;
};

describe('Hono default HTTP server & bring-your-own-server embedding', () => {
  it('serves /_health natively via Hono without invoking Koa middleware', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);

    const koaMiddlewareSpy = vi.fn(async (_ctx: unknown, next: () => Promise<void>) => {
      await next();
    });
    server.use(koaMiddlewareSpy);

    const res = await server.fetch(new Request('http://localhost/_health'));

    expect(res.status).toBe(204);
    expect(res.headers.get('strapi')).toBe('You are so French!');
    expect(koaMiddlewareSpy).not.toHaveBeenCalled();

    // Destroying without ever listening is a clean no-op (lazy httpServer never created)
    await expect(server.destroy()).resolves.toBeUndefined();
  });

  it('listens over TCP via @hono/node-server and bridges legacy Koa routes, koa-body, and Set-Cookie', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);

    server.routes([
      {
        method: 'POST',
        path: '/echo',
        handler: [
          koaBody(),
          (ctx) => {
            ctx.status = 201;
            ctx.append('Set-Cookie', 's1=one; Path=/');
            ctx.append('Set-Cookie', 's2=two; Path=/');
            ctx.body = { echoed: ctx.request.body };
          },
        ],
        config: { auth: false },
      },
    ]);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.httpServer.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${port}`;

      const health = await fetch(`${baseUrl}/_health`);
      expect(health.status).toBe(204);
      expect(health.headers.get('strapi')).toBe('You are so French!');

      const post = await fetch(`${baseUrl}/echo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ engine: 'hono-default' }),
      });
      expect(post.status).toBe(201);
      expect(post.headers.getSetCookie()).toEqual(['s1=one; Path=/', 's2=two; Path=/']);
      await expect(post.json()).resolves.toEqual({ echoed: { engine: 'hono-default' } });
    } finally {
      await server.destroy();
    }

    expect(server.httpServer.listening).toBe(false);
    await server.destroy();
  });

  it('embeds cleanly inside a host Hono app at /cms/* using createFetchHandler({ basePath })', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);

    server.routes([
      {
        method: 'POST',
        path: '/articles',
        handler: [
          koaBody(),
          (ctx) => {
            ctx.status = 201;
            ctx.body = { created: ctx.request.body, query: ctx.query };
          },
        ],
        config: { auth: false },
      },
    ]);

    const hostApp = new Hono();
    hostApp.get('/host-status', (c) => c.json({ host: true }));

    const strapiHandler = server.createFetchHandler({ basePath: '/cms' });
    hostApp.all('/cms/*', (c) => strapiHandler(c.req.raw));

    const hostRes = await hostApp.fetch(new Request('http://localhost/host-status'));
    await expect(hostRes.json()).resolves.toEqual({ host: true });

    const healthRes = await hostApp.fetch(new Request('http://localhost/cms/_health'));
    expect(healthRes.status).toBe(204);
    expect(healthRes.headers.get('strapi')).toBe('You are so French!');

    const createRes = await hostApp.fetch(
      new Request('http://localhost/cms/articles?locale=en', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Embedded in Hono' }),
      })
    );
    expect(createRes.status).toBe(201);
    await expect(createRes.json()).resolves.toEqual({
      created: { title: 'Embedded in Hono' },
      query: { locale: 'en' },
    });

    await server.destroy();
  });

  it('embeds cleanly inside a host node:http server using toNodeHandler({ basePath })', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);

    server.routes([
      {
        method: 'GET',
        path: '/items',
        handler(ctx) {
          ctx.body = { items: ['a', 'b'], filter: ctx.query.filter };
        },
        config: { auth: false },
      },
    ]);

    const strapiNodeHandler = server.toNodeHandler({ basePath: '/cms' });
    const hostServer = http.createServer((req, res) => {
      if (req.url?.startsWith('/cms')) {
        strapiNodeHandler(req, res);
        return;
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ owner: 'host-node' }));
    });

    await new Promise<void>((resolve) => {
      hostServer.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = hostServer.address() as AddressInfo;

      const hostRes = await fetch(`http://127.0.0.1:${port}/`);
      await expect(hostRes.json()).resolves.toEqual({ owner: 'host-node' });

      const cmsRes = await fetch(`http://127.0.0.1:${port}/cms/items?filter=active`);
      expect(cmsRes.status).toBe(200);
      await expect(cmsRes.json()).resolves.toEqual({ items: ['a', 'b'], filter: 'active' });
    } finally {
      await new Promise<void>((resolve, reject) => {
        hostServer.close((err) => (err ? reject(err) : resolve()));
      });
      await server.destroy();
    }
  });

  it('embeds cleanly inside a host Koa app using toNodeHandler({ basePath })', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);

    server.routes([
      {
        method: 'GET',
        path: '/ping',
        handler(ctx) {
          ctx.body = { pong: 'from-strapi' };
        },
        config: { auth: false },
      },
    ]);

    const strapiNodeHandler = server.toNodeHandler({ basePath: '/cms' });
    const hostKoa = new Koa();

    hostKoa.use(async (ctx, next) => {
      if (ctx.path.startsWith('/cms')) {
        ctx.respond = false;
        strapiNodeHandler(ctx.req, ctx.res);
        return;
      }
      await next();
    });

    hostKoa.use((ctx) => {
      ctx.body = { owner: 'host-koa' };
    });

    const hostServer = http.createServer(hostKoa.callback());
    await new Promise<void>((resolve) => {
      hostServer.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = hostServer.address() as AddressInfo;

      const hostRes = await fetch(`http://127.0.0.1:${port}/hello`);
      await expect(hostRes.json()).resolves.toEqual({ owner: 'host-koa' });

      const cmsRes = await fetch(`http://127.0.0.1:${port}/cms/ping`);
      expect(cmsRes.status).toBe(200);
      await expect(cmsRes.json()).resolves.toEqual({ pong: 'from-strapi' });
    } finally {
      await new Promise<void>((resolve, reject) => {
        hostServer.close((err) => (err ? reject(err) : resolve()));
      });
      await server.destroy();
    }
  });

  it('preserves global Request/Response classes and forwards real client IP over Node HTTP', async () => {
    const originalRequest = globalThis.Request;
    const originalResponse = globalThis.Response;

    const strapi = createMockStrapi();
    const server = createServer(strapi);

    server.routes([
      {
        method: 'GET',
        path: '/whoami',
        handler(ctx) {
          ctx.body = { ip: ctx.ip };
        },
        config: { auth: false },
      },
    ]);

    const nodeHandler = server.toNodeHandler();
    expect(globalThis.Request).toBe(originalRequest);
    expect(globalThis.Response).toBe(originalResponse);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      expect(globalThis.Request).toBe(originalRequest);
      expect(globalThis.Response).toBe(originalResponse);
      expect(typeof nodeHandler).toBe('function');

      const { port } = server.httpServer.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/whoami`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ip: string };
      expect(body.ip).toMatch(/127\.0\.0\.1|::1/);
    } finally {
      await server.destroy();
    }
  });

  it('dispatches HTTP Upgrade requests to framework-agnostic server.upgrade() handlers on httpServer', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);

    let sawHead = false;
    let sawRealSocket = false;

    server.upgrade('/ws-upgrade-test', (req, socket, head) => {
      sawHead = Buffer.isBuffer(head);
      sawRealSocket = typeof (socket as { localPort?: number }).localPort === 'number';
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `X-Upgrade-Path: ${req.url}\r\n\r\n`
      );
      socket.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.httpServer.address() as AddressInfo;
      const upgradeRes = await new Promise<{
        statusCode?: number;
        headers: http.IncomingHttpHeaders;
      }>((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/ws-upgrade-test?foo=1',
          method: 'GET',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
          },
        });
        req.on('upgrade', (res, socket) => {
          socket.destroy();
          resolve({ statusCode: res.statusCode, headers: res.headers });
        });
        req.on('response', (res) => {
          res.resume();
          resolve({ statusCode: res.statusCode, headers: res.headers });
        });
        req.on('error', reject);
        req.end();
      });

      expect(sawHead).toBe(true);
      expect(sawRealSocket).toBe(true);
      expect(upgradeRes.statusCode).toBe(101);
      expect(upgradeRes.headers['x-upgrade-path']).toBe('/ws-upgrade-test?foo=1');

      // Unmatched upgrade path returns 404 when Strapi owns the server
      const missingRes = await new Promise<number | undefined>((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/does-not-exist',
          method: 'GET',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
          },
        });
        req.on('response', (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
      expect(missingRes).toBe(404);
    } finally {
      await server.destroy();
    }
  });

  it('attaches upgrade handlers with basePath to an external embedded Node http.Server', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);

    server.upgrade('/admin/transfer/runner/push', (_req, socket) => {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          'X-Embedded-Upgrade: ok\r\n\r\n'
      );
      socket.end();
    });

    const hostServer = http.createServer(server.toNodeHandler({ basePath: '/cms' }));
    const detach = server.attachUpgradeHandlers(hostServer, { basePath: '/cms' });

    await new Promise<void>((resolve) => {
      hostServer.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = hostServer.address() as AddressInfo;
      const upgradeRes = await new Promise<{
        statusCode?: number;
        headers: http.IncomingHttpHeaders;
      }>((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/cms/admin/transfer/runner/push',
          method: 'GET',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
          },
        });
        req.on('upgrade', (res, socket) => {
          socket.destroy();
          resolve({ statusCode: res.statusCode, headers: res.headers });
        });
        req.on('response', (res) => {
          res.resume();
          resolve({ statusCode: res.statusCode, headers: res.headers });
        });
        req.on('error', reject);
        req.end();
      });

      expect(upgradeRes.statusCode).toBe(101);
      expect(upgradeRes.headers['x-embedded-upgrade']).toBe('ok');
    } finally {
      detach();
      await new Promise<void>((resolve) => {
        hostServer.close(() => resolve());
      });
      await server.destroy();
    }
  });
});
