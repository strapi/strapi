import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect } from 'vitest';
import type { Core } from '@strapi/types';

import { createServer } from '../index';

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

describe('Embeddable Strapi server & real-time HTTP Upgrades', () => {
  it('handles Fetch requests directly via server.fetch() and createFetchHandler({ basePath }) without opening a listening socket', async () => {
    const server = createServer(createMockStrapi());

    server.route({
      method: 'GET',
      path: '/items/:id',
      handler(ctx) {
        return ctx.response.json({ id: ctx.params.id, q: ctx.query.q ?? null });
      },
    });

    const health = await server.fetch(new Request('http://localhost/_health'));
    expect(health.status).toBe(204);
    expect(health.headers.get('strapi')).toBe('You are so French!');

    const mounted = server.createFetchHandler({ basePath: '/cms' });
    const item = await mounted(new Request('http://host.example/cms/items/42?q=ok'));
    expect(item.status).toBe(200);
    await expect(item.json()).resolves.toEqual({ id: '42', q: 'ok' });

    // destroy() succeeds cleanly when httpServer was never lazily allocated
    await server.destroy();
  });

  it('embeds into an external Node http.Server with basePath and parameterized Upgrade handlers (Data Transfer + Live Collab)', async () => {
    const server = createServer(createMockStrapi());

    server.route({
      method: 'GET',
      path: '/ping',
      handler(ctx) {
        return ctx.response.json({ ok: true });
      },
    });

    // Exact path upgrade (Data Transfer style)
    server.upgrade('/admin/transfer/runner/push', (_req, socket, head) => {
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `X-Head-Buf: ${Buffer.isBuffer(head)}`,
          '',
          '',
        ].join('\r\n')
      );
      socket.end();
    });

    // Parameterized path upgrade (Live Collab style: /admin/collab/:model/:documentId)
    server.upgrade('/admin/collab/:model/:documentId', (_req, socket, _head, { params, path }) => {
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `X-Collab-Model: ${params.model}`,
          `X-Collab-Doc: ${params.documentId}`,
          `X-Collab-Path: ${path}`,
          '',
          '',
        ].join('\r\n')
      );
      socket.end();
    });

    const nodeHandler = server.toNodeHandler({ basePath: '/cms' });
    const hostServer = http.createServer((req, res) => {
      if (req.url === '/cms' || req.url?.startsWith('/cms/')) {
        nodeHandler(req, res);
        return;
      }
      res.statusCode = 200;
      res.end('host-app');
    });

    const detach = server.attachUpgradeHandlers(hostServer, { basePath: '/cms' });

    await new Promise<void>((resolve) => {
      hostServer.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = hostServer.address() as AddressInfo;

      // Host app route untouched
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('host-app');

      // Embedded Strapi HTTP route
      await expect((await fetch(`http://127.0.0.1:${port}/cms/ping`)).json()).resolves.toEqual({
        ok: true,
      });

      // Embedded exact upgrade (Data Transfer)
      const pushUpgrade = await new Promise<{
        statusCode?: number;
        headers: http.IncomingHttpHeaders;
      }>((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/cms/admin/transfer/runner/push',
          method: 'GET',
          headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
        });
        req.on('upgrade', (res, socket) => {
          socket.destroy();
          resolve({ statusCode: res.statusCode, headers: res.headers });
        });
        req.on('error', reject);
        req.end();
      });
      expect(pushUpgrade.statusCode).toBe(101);
      expect(pushUpgrade.headers['x-head-buf']).toBe('true');

      // Embedded parameterized upgrade (Live Collab)
      const collabUpgrade = await new Promise<{
        statusCode?: number;
        headers: http.IncomingHttpHeaders;
      }>((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/cms/admin/collab/api::article.article/doc-123',
          method: 'GET',
          headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
        });
        req.on('upgrade', (res, socket) => {
          socket.destroy();
          resolve({ statusCode: res.statusCode, headers: res.headers });
        });
        req.on('error', reject);
        req.end();
      });
      expect(collabUpgrade.statusCode).toBe(101);
      expect(collabUpgrade.headers['x-collab-model']).toBe('api::article.article');
      expect(collabUpgrade.headers['x-collab-doc']).toBe('doc-123');
      expect(collabUpgrade.headers['x-collab-path']).toBe(
        '/admin/collab/api::article.article/doc-123'
      );
    } finally {
      detach();
      await new Promise<void>((resolve) => {
        hostServer.close(() => resolve());
      });
      await server.destroy();
    }
  });

  it('returns 404 for unmatched upgrades on standalone httpServer and rejects invalid upgrade path patterns', async () => {
    const server = createServer(createMockStrapi());

    expect(() => server.upgrade('/collab/:id(\\d+)', () => {})).toThrow(
      /outside Strapi's supported path syntax/
    );

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.httpServer.address() as AddressInfo;
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/unknown-upgrade',
          method: 'GET',
          headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
        });
        req.on('response', (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
      expect(status).toBe(404);
    } finally {
      await server.destroy();
    }
  });
});
