import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import type { Core, Modules } from '@strapi/types';
import { errors } from '@strapi/utils';
import { registerDataTransferUpgradeHandlers } from '../runner';

const { authenticateHeaderMock, verifyMock } = vi.hoisted(() => ({
  authenticateHeaderMock: vi.fn(),
  verifyMock: vi.fn(),
}));

vi.mock('../../../strategies/data-transfer', () => ({
  default: {
    authenticateHeader: (...args: unknown[]) => authenticateHeaderMock(...args),
    verify: (...args: unknown[]) => verifyMock(...args),
  },
}));

const createMockSocket = () => {
  const chunks: string[] = [];
  const socket = {
    destroyed: false,
    writable: true,
    setTimeout: vi.fn(),
    write: vi.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    end: vi.fn((chunk?: string) => {
      if (chunk) {
        chunks.push(chunk);
      }
      return socket;
    }),
    destroy: vi.fn(() => {
      socket.destroyed = true;
      return socket;
    }),
    getOutput: () => chunks.join(''),
  };
  return socket;
};

const createMockStrapi = (options?: {
  remoteEnabled?: boolean;
  hasValidTokenSalt?: boolean;
  proxy?: boolean | { trust?: boolean; koa?: boolean; ipHeader?: string };
}) => {
  const registeredHandlers = new Map<string, Modules.Server.UpgradeHandler>();

  const strapi = {
    config: {
      get: vi.fn((key: string) => {
        if (key === 'server.transfer.remote.enabled') {
          return options?.remoteEnabled ?? true;
        }
        if (key === 'server.proxy') {
          return options?.proxy;
        }
        return undefined;
      }),
    },
    service: vi.fn(() => ({
      utils: {
        isRemoteTransferEnabled: () =>
          (options?.remoteEnabled ?? true) && (options?.hasValidTokenSalt ?? true),
        hasValidTokenSalt: () => options?.hasValidTokenSalt ?? true,
      },
    })),
    server: {
      upgrade: vi.fn((path: string, handler: Modules.Server.UpgradeHandler) => {
        registeredHandlers.set(path, handler);
      }),
    },
    log: {
      http: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  };

  return {
    strapi: strapi as unknown as Core.Strapi,
    registeredHandlers,
  };
};

describe('Data transfer upgrade runner (RFC 2 hardening)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('registers literal /admin/transfer/runner/push and /admin/transfer/runner/pull paths', () => {
    const { strapi, registeredHandlers } = createMockStrapi();
    registerDataTransferUpgradeHandlers({ strapi });

    expect(registeredHandlers.has('/admin/transfer/runner/push')).toBe(true);
    expect(registeredHandlers.has('/admin/transfer/runner/pull')).toBe(true);
  });

  test('flushes 401 JSON errors via socket.end without synchronous socket.destroy and logs via strapi.log.http', async () => {
    authenticateHeaderMock.mockResolvedValue({
      authenticated: false,
      error: new errors.UnauthorizedError('Invalid token'),
    });

    const { strapi, registeredHandlers } = createMockStrapi();
    registerDataTransferUpgradeHandlers({ strapi });

    const handler = registeredHandlers.get('/admin/transfer/runner/push')!;
    const socket = createMockSocket();
    const req = {
      url: '/admin/transfer/runner/push?secret=1',
      headers: {},
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as http.IncomingMessage;

    await handler(req, socket as unknown as Duplex, Buffer.alloc(0));

    expect(socket.end).toHaveBeenCalledTimes(1);
    expect(socket.destroy).not.toHaveBeenCalled();
    expect(socket.getOutput()).toContain('HTTP/1.1 401 Unauthorized');
    expect(socket.getOutput()).toContain('Invalid token');
    expect(strapi.log.http).toHaveBeenCalledWith(
      expect.stringContaining('WS UPGRADE /admin/transfer/runner/push (10.0.0.1) attempt')
    );
    expect(strapi.log.http).toHaveBeenCalledWith(
      expect.stringContaining('WS UPGRADE /admin/transfer/runner/push (10.0.0.1) rejected (401)')
    );
    expect(authenticateHeaderMock).toHaveBeenCalledWith(undefined, strapi);
  });

  test('rate limits failed auth attempts per client IP with 429 and respects server.proxy.trust', async () => {
    authenticateHeaderMock.mockResolvedValue({
      authenticated: false,
    });

    const { strapi, registeredHandlers } = createMockStrapi({
      proxy: { trust: true },
    });
    registerDataTransferUpgradeHandlers({ strapi });

    const pushHandler = registeredHandlers.get('/admin/transfer/runner/push')!;
    const pullHandler = registeredHandlers.get('/admin/transfer/runner/pull')!;

    for (let i = 0; i < 20; i += 1) {
      const socket = createMockSocket();
      const req = {
        url: '/admin/transfer/runner/push',
        headers: { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' },
        socket: { remoteAddress: '10.0.0.1' },
      } as unknown as http.IncomingMessage;

      await pushHandler(req, socket as unknown as Duplex, Buffer.alloc(0));
      expect(socket.getOutput()).toContain('HTTP/1.1 401 Unauthorized');
    }

    // 21st attempt from same forwarded IP (even on /pull) is rate-limited with 429
    const blockedSocket = createMockSocket();
    await pullHandler(
      {
        url: '/admin/transfer/runner/pull',
        headers: { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' },
        socket: { remoteAddress: '10.0.0.1' },
      } as unknown as http.IncomingMessage,
      blockedSocket as unknown as Duplex,
      Buffer.alloc(0)
    );
    expect(blockedSocket.getOutput()).toContain('HTTP/1.1 429 Too Many Requests');
    expect(blockedSocket.getOutput()).toContain('Retry-After: 60');

    // A different forwarded IP is NOT blocked
    const otherSocket = createMockSocket();
    await pushHandler(
      {
        url: '/admin/transfer/runner/push',
        headers: { 'x-forwarded-for': '203.0.113.99, 10.0.0.1' },
        socket: { remoteAddress: '10.0.0.1' },
      } as unknown as http.IncomingMessage,
      otherSocket as unknown as Duplex,
      Buffer.alloc(0)
    );
    expect(otherSocket.getOutput()).toContain('HTTP/1.1 401 Unauthorized');
  });

  test('ignores X-Forwarded-For when server.proxy trust is disabled', async () => {
    authenticateHeaderMock.mockResolvedValue({ authenticated: false });

    const { strapi, registeredHandlers } = createMockStrapi({ proxy: { trust: false } });
    registerDataTransferUpgradeHandlers({ strapi });

    const pushHandler = registeredHandlers.get('/admin/transfer/runner/push')!;
    const socket = createMockSocket();
    await pushHandler(
      {
        url: '/admin/transfer/runner/push',
        headers: { 'x-forwarded-for': '198.51.100.77' },
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as http.IncomingMessage,
      socket as unknown as Duplex,
      Buffer.alloc(0)
    );

    expect(strapi.log.http).toHaveBeenCalledWith(
      expect.stringContaining('WS UPGRADE /admin/transfer/runner/push (127.0.0.1) attempt')
    );
  });
});
