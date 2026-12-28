import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Duplex } from 'node:stream';
import { describe, it, expect, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { createStrapi } from '../../../index';
import { loadConfiguration } from '../../../configuration';
import { destroyOnSignal } from '../../../utils/signals';
import { createServer } from '../index';

const createMockStrapi = (overrides: { basePath?: string; eventHub?: any } = {}): Core.Strapi => {
  const emit = vi.fn(async () => {});

  return {
    config: {
      get(key: string, defaultValue?: unknown) {
        if (key === 'server.basePath') {
          return overrides.basePath ?? defaultValue;
        }
        return defaultValue;
      },
    },
    eventHub: overrides.eventHub ?? { emit },
    log: {
      error() {},
      warn() {},
      info() {},
      debug() {},
    },
    stopWithError(err: unknown) {
      throw err instanceof Error ? err : new Error(String(err));
    },
  } as unknown as Core.Strapi;
};

describe('Embeddable Strapi server & real-time HTTP Upgrades (RFC 2)', () => {
  it('supports bound server.fetch, toFetchHandler({ basePath }), ctx.basePath/originalUrl, and fail-closed 404 without allocating httpServer', async () => {
    const strapi = createMockStrapi({ basePath: '/cms' });
    const server = createServer(strapi);

    server.routes([
      {
        method: 'GET',
        path: '/items/:id',
        handler(ctx) {
          ctx.body = {
            id: ctx.params.id,
            q: ctx.query.q ?? null,
            basePath: ctx.basePath,
            originalUrl: ctx.originalUrl,
          };
        },
        config: { auth: false },
      },
    ]);

    // Destructured bound `fetch` works with zero `this` binding
    const { fetch: strapiFetch } = server;
    const health = await strapiFetch(new Request('http://localhost/cms/_health'));
    expect(health.status).toBe(204);
    expect(health.headers.get('strapi')).toBe('You are so French!');

    // `server.ready` emitted once lazily on first embedded request
    expect(strapi.eventHub.emit).toHaveBeenCalledTimes(1);
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('server.ready');

    // Configured default `server.basePath` is fail-closed
    const outside = await strapiFetch(new Request('http://localhost/items/42'));
    expect(outside.status).toBe(404);

    // Path traversal escaping basePath fails closed with 404
    const traversal = await strapiFetch(new Request('http://localhost/cms/../items/42'));
    expect(traversal.status).toBe(404);

    // Mounted handler propagates ctx.basePath and ctx.originalUrl
    const mounted = server.toFetchHandler({ basePath: '/api-cms' });
    const item = await mounted(new Request('http://host.example/api-cms/items/42?q=ok'));
    expect(item.status).toBe(200);
    await expect(item.json()).resolves.toEqual({
      id: '42',
      q: 'ok',
      basePath: '/api-cms',
      originalUrl: '/api-cms/items/42?q=ok',
    });

    // destroy() succeeds cleanly when httpServer was never lazily allocated,
    // and reading httpServer after destroy() does NOT resurrect a brand-new server.
    await server.destroy();
    expect(() => server.httpServer).toThrow(/Cannot access strapi\.server\.httpServer/);
  });

  it('provides zero-bridge toNodeHandler() with fail-closed basePath, req.url restoration, Express baseUrl/stripBasePath:false, and ctx.basePath/originalUrl', async () => {
    const strapi = createMockStrapi();
    const server = createServer(strapi);

    server.routes([
      {
        method: 'GET',
        path: '/inspect',
        handler(ctx) {
          ctx.body = {
            path: ctx.path,
            basePath: ctx.basePath,
            originalUrl: ctx.originalUrl,
            query: ctx.query,
          };
        },
        config: { auth: false },
      },
    ]);

    const nodeHandler = server.toNodeHandler({ basePath: '/cms' });
    const seenUrlsAfterFinish: string[] = [];

    const hostServer = http.createServer((req, res) => {
      res.once('finish', () => {
        seenUrlsAfterFinish.push(req.url ?? '');
      });

      if (req.url?.startsWith('/express-mounted/')) {
        // Simulate Express `app.use('/cms', strapiHandler)` where Express sets req.baseUrl & req.originalUrl
        const expressReq = req as http.IncomingMessage & {
          baseUrl?: string;
          originalUrl?: string;
        };
        expressReq.baseUrl = '/cms';
        expressReq.originalUrl = '/cms/inspect?via=express';
        req.url = '/inspect?via=express';
        nodeHandler(req, res);
        return;
      }

      if (req.url?.startsWith('/no-strip/')) {
        const noStripHandler = server.toNodeHandler({ basePath: '/cms', stripBasePath: false });
        req.url = '/inspect?via=nostrip';
        noStripHandler(req, res);
        return;
      }

      nodeHandler(req, res);
    });

    await new Promise<void>((resolve) => {
      hostServer.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = hostServer.address() as AddressInfo;

      // Normal basePath-stripped request
      const okRes = await fetch(`http://127.0.0.1:${port}/cms/inspect?a=1`);
      expect(okRes.status).toBe(200);
      await expect(okRes.json()).resolves.toEqual({
        path: '/inspect',
        basePath: '/cms',
        originalUrl: '/cms/inspect?a=1',
        query: { a: '1' },
      });

      // Fail-closed 404 JSON outside basePath
      const outsideRes = await fetch(`http://127.0.0.1:${port}/inspect`);
      expect(outsideRes.status).toBe(404);
      await expect(outsideRes.json()).resolves.toEqual({
        data: null,
        error: {
          status: 404,
          name: 'NotFoundError',
          message: 'Not Found',
          details: {},
        },
      });

      // Fail-closed 404 on traversal outside basePath
      const traversalRes = await fetch(`http://127.0.0.1:${port}/cms/../inspect`);
      expect(traversalRes.status).toBe(404);

      // Express-mounted (req.baseUrl === basePath)
      const expressRes = await fetch(`http://127.0.0.1:${port}/express-mounted/inspect`);
      expect(expressRes.status).toBe(200);
      await expect(expressRes.json()).resolves.toEqual({
        path: '/inspect',
        basePath: '/cms',
        originalUrl: '/cms/inspect?via=express',
        query: { via: 'express' },
      });

      // Explicit stripBasePath: false
      const noStripRes = await fetch(`http://127.0.0.1:${port}/no-strip/inspect`);
      expect(noStripRes.status).toBe(200);
      await expect(noStripRes.json()).resolves.toEqual({
        path: '/inspect',
        basePath: '/cms',
        originalUrl: '/inspect?via=nostrip',
        query: { via: 'nostrip' },
      });

      // Host logger saw restored original `req.url` after finish
      expect(seenUrlsAfterFinish).toContain('/cms/inspect?a=1');
    } finally {
      await new Promise<void>((resolve) => {
        hostServer.close(() => resolve());
      });
      await server.destroy();
    }
  });

  it('embeds into an external Node http.Server with basePath, parameterized upgrades, deterministic specificity, double-attach guard, and onUnmatched: ignore', async () => {
    const server = createServer(createMockStrapi());

    server.routes([
      {
        method: 'GET',
        path: '/ping',
        handler(ctx) {
          ctx.body = { ok: true };
        },
        config: { auth: false },
      },
    ]);

    // Register wildcard & param routes BEFORE static route to prove deterministic specificity
    server.upgrade('/admin/transfer/*', (_req, socket) => {
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          'X-Matched: wildcard',
          '',
          '',
        ].join('\r\n')
      );
      socket.end();
    });

    server.upgrade('/admin/transfer/runner/:action', (_req, socket, _head, { params }) => {
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `X-Matched: param:${params.action}`,
          '',
          '',
        ].join('\r\n')
      );
      socket.end();
    });

    server.upgrade('/admin/transfer/runner/push', (_req, socket, head, ctx) => {
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          'X-Matched: static-push',
          `X-Head-Buf: ${Buffer.isBuffer(head)}`,
          `X-Has-Host-Server: ${Boolean(ctx.server)}`,
          '',
          '',
        ].join('\r\n')
      );
      socket.end();
    });

    // Duplicate upgrade path registration throws
    expect(() => server.upgrade('/admin/transfer/runner/push', () => {})).toThrow(
      /Duplicate upgrade handler/
    );

    // Upgrade routes appear in listRoutes()
    expect(server.listRoutes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'GET',
          path: '/admin/transfer/runner/push',
          info: { type: 'upgrade' },
        }),
      ])
    );

    const nodeHandler = server.toNodeHandler({ basePath: '/cms' });
    const hostServer = http.createServer((req, res) => {
      if (req.url === '/cms' || req.url?.startsWith('/cms/')) {
        nodeHandler(req, res);
        return;
      }
      res.statusCode = 200;
      res.end('host-app');
    });

    // Host-owned upgrade listener (must still work with default onUnmatched: 'ignore')
    hostServer.on('upgrade', (req, socket) => {
      if (req.url === '/host-ws') {
        socket.write(
          [
            'HTTP/1.1 101 Switching Protocols',
            'Upgrade: websocket',
            'Connection: Upgrade',
            'X-Matched: host-ws',
            '',
            '',
          ].join('\r\n')
        );
        socket.end();
      }
    });

    // Double-attach returns the same detach callback and does not double-register
    const detach1 = server.attachUpgradeHandlers(hostServer, { basePath: '/cms' });
    const detach2 = server.attachUpgradeHandlers(hostServer, { basePath: '/cms' });
    expect(detach2).toBe(detach1);

    await new Promise<void>((resolve) => {
      hostServer.listen(0, '127.0.0.1', resolve);
    });

    const sendUpgrade = (reqPath: string) =>
      new Promise<{ statusCode?: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: (hostServer.address() as AddressInfo).port,
          path: reqPath,
          method: 'GET',
          headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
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

    try {
      const { port } = hostServer.address() as AddressInfo;

      // Host app route untouched
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('host-app');

      // Embedded Strapi HTTP route
      await expect((await fetch(`http://127.0.0.1:${port}/cms/ping`)).json()).resolves.toEqual({
        ok: true,
      });

      // Static beats :param and * despite being registered last
      const pushRes = await sendUpgrade('/cms/admin/transfer/runner/push');
      expect(pushRes.statusCode).toBe(101);
      expect(pushRes.headers['x-matched']).toBe('static-push');
      expect(pushRes.headers['x-head-buf']).toBe('true');
      expect(pushRes.headers['x-has-host-server']).toBe('true');

      // :param beats *
      const pullRes = await sendUpgrade('/cms/admin/transfer/runner/pull');
      expect(pullRes.statusCode).toBe(101);
      expect(pullRes.headers['x-matched']).toBe('param:pull');

      // Host-owned upgrade path outside basePath is ignored by Strapi and handled by host
      const hostWsRes = await sendUpgrade('/host-ws');
      expect(hostWsRes.statusCode).toBe(101);
      expect(hostWsRes.headers['x-matched']).toBe('host-ws');

      // Protocol-relative URL is rejected with 400
      const protoRelRes = await sendUpgrade('//evil.com/cms/admin/transfer/runner/push');
      expect(protoRelRes.statusCode).toBe(400);
    } finally {
      // server.destroy() runs tracked detach callbacks automatically
      await server.destroy();
      // Only the hostServer's own listener should remain
      expect(hostServer.listenerCount('upgrade')).toBe(1);
      await new Promise<void>((resolve) => {
        hostServer.close(() => resolve());
      });
    }
  });

  it('handles upgrade errors safely (socket ECONNRESET before await, async throw before/after 101, onUnmatched: reject)', async () => {
    const server = createServer(createMockStrapi());

    let socketErrorDuringAsyncCompleted = false;
    server.upgrade('/ws/socket-error', async (_req, socket) => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
      // Emitting an error on the socket must NOT crash the process
      socket.emit('error', Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' }));
      socketErrorDuringAsyncCompleted = true;
      socket.destroy();
    });

    server.upgrade('/ws/throw-before-101', async () => {
      await Promise.resolve();
      throw new Error('DB auth failed');
    });

    server.upgrade('/ws/throw-after-101', async (_req, socket) => {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
      );
      await Promise.resolve();
      throw new Error('Post-upgrade crash');
    });

    const hostServer = http.createServer();
    server.attachUpgradeHandlers(hostServer, { basePath: '/cms', onUnmatched: 'reject' });

    const runSyntheticUpgrade = (url: string) => {
      const chunks: string[] = [];
      const socket = new Duplex({
        read() {},
        write(chunk, _enc, cb) {
          chunks.push(chunk.toString('utf8'));
          cb();
        },
      });
      const req = {
        method: 'GET',
        url,
        headers: { upgrade: 'websocket', connection: 'Upgrade' },
      } as http.IncomingMessage;

      hostServer.emit('upgrade', req, socket, Buffer.alloc(0));
      return { socket, getOutput: () => chunks.join('') };
    };

    try {
      // 1. Outside basePath with onUnmatched: 'reject' -> 404 JSON
      const outside = runSyntheticUpgrade('/other/path');
      await vi.waitFor(() => {
        expect(outside.getOutput()).toContain('HTTP/1.1 404 Not Found');
      });

      // 2. Socket ECONNRESET during async handler does not throw uncaught error
      runSyntheticUpgrade('/cms/ws/socket-error');
      await vi.waitFor(() => {
        expect(socketErrorDuringAsyncCompleted).toBe(true);
      });

      // 3. Async rejection before 101 writes HTTP 500 JSON
      const before101 = runSyntheticUpgrade('/cms/ws/throw-before-101');
      await vi.waitFor(() => {
        expect(before101.getOutput()).toContain('HTTP/1.1 500 Internal Server Error');
      });

      // 4. Async rejection after 101 does NOT write HTTP/1.1 500 into live frames
      const after101 = runSyntheticUpgrade('/cms/ws/throw-after-101');
      await vi.waitFor(() => {
        expect(after101.socket.destroyed).toBe(true);
      });
      expect(after101.getOutput()).toContain('HTTP/1.1 101 Switching Protocols');
      expect(after101.getOutput()).not.toContain('HTTP/1.1 500');
    } finally {
      await server.destroy();
    }
  });

  it('returns 404 for unmatched upgrades on standalone httpServer, rejects invalid patterns, and keeps closed httpServer reference after destroy()', async () => {
    const server = createServer(createMockStrapi());

    expect(() => server.upgrade('/collab/:id(\\d+)', () => {})).toThrow(
      /outside Strapi's supported path syntax/
    );

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    const originalHttpServer = server.httpServer;
    expect(originalHttpServer.listening).toBe(true);

    try {
      const { port } = originalHttpServer.address() as AddressInfo;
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

    // After destroy(), server.httpServer returns the same closed instance (never resurrected)
    expect(server.httpServer).toBe(originalHttpServer);
    expect(server.httpServer.listening).toBe(false);
  });
});

describe('Embedded-safe Strapi lifecycle & basePath config coherence (RFC 2)', () => {
  it('preserves pre-existing process SIGTERM/SIGINT listeners across createStrapi() + destroy() and removes only Strapi signal listeners', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-embedded-signals-'));
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'test-app' }));
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'config', 'database.js'),
      `module.exports = { connection: { client: 'sqlite', connection: { filename: ':memory:' }, useNullAsDefault: true } };`
    );

    const hostSigterm = vi.fn();
    const hostSigint = vi.fn();
    process.on('SIGTERM', hostSigterm);
    process.on('SIGINT', hostSigint);

    const sigtermBefore = process.listenerCount('SIGTERM');
    const sigintBefore = process.listenerCount('SIGINT');

    try {
      const strapi = createStrapi({ appDir: tmpDir, distDir: tmpDir });

      // createStrapi() must NOT register OS signal handlers
      expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);
      expect(process.listenerCount('SIGINT')).toBe(sigintBefore);

      // destroyOnSignal() returns a targeted cleanup function that leaves host listeners intact
      const cleanup = destroyOnSignal(strapi);
      expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore + 1);
      expect(process.listenerCount('SIGINT')).toBe(sigintBefore + 1);

      cleanup();
      expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);
      expect(process.listenerCount('SIGINT')).toBe(sigintBefore);

      // strapi.destroy() must NOT wipe host listeners (no process.removeAllListeners())
      await strapi.destroy();
      expect(process.listeners('SIGTERM')).toContain(hostSigterm);
      expect(process.listeners('SIGINT')).toContain(hostSigint);
    } finally {
      process.off('SIGTERM', hostSigterm);
      process.off('SIGINT', hostSigint);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('normalizes basePath in loadConfiguration(), derives server.url when unset, and fails fast on mismatch', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-basepath-config-'));
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'test-app' }));

    try {
      const config = loadConfiguration({
        appDir: tmpDir,
        distDir: tmpDir,
        basePath: '/cms/',
      });
      expect(config.server.basePath).toBe('/cms');
      expect(config.server.url).toBe('/cms');
      expect(config.admin.url).toBe('/cms/admin');

      // Malformed traversal basePath throws immediately
      expect(() =>
        loadConfiguration({
          appDir: tmpDir,
          distDir: tmpDir,
          basePath: '/cms/../evil',
        })
      ).toThrow(/Invalid basePath/);

      // Mismatch between server.url and basePath throws immediately
      fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, 'config', 'server.js'),
        `module.exports = { url: 'https://example.com/other' };`
      );
      expect(() =>
        loadConfiguration({
          appDir: tmpDir,
          distDir: tmpDir,
          basePath: '/cms',
        })
      ).toThrow(/Inconsistent Strapi configuration/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
