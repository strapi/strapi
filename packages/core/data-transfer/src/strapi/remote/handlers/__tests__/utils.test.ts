import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Core } from '@strapi/types';
import { WebSocket, type WebSocketServer } from 'ws';

import { handleWSUpgrade, handlerControllerFactory } from '../utils';

const createMockSocket = () => {
  const chunks: string[] = [];
  const socket = {
    destroyed: false,
    writable: true,
    setTimeout: jest.fn(),
    write: jest.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    end: jest.fn((chunk?: string) => {
      if (chunk) {
        chunks.push(chunk);
      }
      return socket;
    }),
    destroy: jest.fn(() => {
      socket.destroyed = true;
      return socket;
    }),
    getOutput: () => chunks.join(''),
  };

  return socket;
};

const createMockWs = () => {
  const emitter = new EventEmitter();
  const ws = Object.assign(emitter, {
    readyState: WebSocket.OPEN,
    send: jest.fn((_payload: unknown, cb?: (err?: Error) => void) => {
      cb?.();
    }),
    terminate: jest.fn(),
  });
  return ws;
};

const createMockStrapi = () => {
  const httpServerGetter = jest.fn(() => ({
    headersTimeout: 60_000,
    requestTimeout: 300_000,
  }));

  const server = {};
  Object.defineProperty(server, 'httpServer', {
    get: httpServerGetter,
    enumerable: true,
  });

  const strapi = {
    server,
    db: {
      lifecycles: {
        disable: jest.fn(),
        enable: jest.fn(),
      },
    },
    log: {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    },
  };

  return { strapi: strapi as unknown as Core.Strapi, httpServerGetter };
};

describe('data-transfer remote handler utils (RFC 2 hardening)', () => {
  test('sets socket.setTimeout(0) on upgraded socket without touching strapi.server.httpServer', () => {
    const { strapi, httpServerGetter } = createMockStrapi();
    const socket = createMockSocket();
    const reqSocket = createMockSocket();
    const ws = createMockWs();

    const wss = {
      handleUpgrade: jest.fn(
        (
          req: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          cb: (client: unknown, request: IncomingMessage) => void
        ) => {
          cb(ws, req);
        }
      ),
      emit: jest.fn(),
    } as unknown as WebSocketServer;

    const req = {
      headers: { upgrade: 'websocket' },
      socket: reqSocket,
    } as unknown as IncomingMessage;

    const callback = jest.fn();

    handleWSUpgrade(wss, req, socket as unknown as Duplex, Buffer.alloc(0), callback, strapi);

    expect(httpServerGetter).not.toHaveBeenCalled();
    expect(socket.setTimeout).toHaveBeenCalledWith(0);
    expect(reqSocket.setTimeout).toHaveBeenCalledWith(0);
    expect(strapi.db.lifecycles.disable).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledTimes(1);

    // Closing the WebSocket restores lifecycles and releases lock
    ws.emit('close');
    expect(strapi.db.lifecycles.enable).toHaveBeenCalledTimes(1);
  });

  test('rejects concurrent upgrades on the same Strapi instance with 409 Conflict via socket.end', () => {
    const { strapi } = createMockStrapi();
    const socket1 = createMockSocket();
    const socket2 = createMockSocket();
    const socket3 = createMockSocket();
    const ws1 = createMockWs();
    const ws3 = createMockWs();

    const wss = {
      handleUpgrade: jest
        .fn()
        .mockImplementationOnce(
          (
            req: IncomingMessage,
            _socket: Duplex,
            _head: Buffer,
            cb: (client: unknown, request: IncomingMessage) => void
          ) => {
            cb(ws1, req);
          }
        )
        .mockImplementationOnce(
          (
            req: IncomingMessage,
            _socket: Duplex,
            _head: Buffer,
            cb: (client: unknown, request: IncomingMessage) => void
          ) => {
            cb(ws3, req);
          }
        ),
      emit: jest.fn(),
    } as unknown as WebSocketServer;

    const req = { headers: { upgrade: 'websocket' } } as unknown as IncomingMessage;

    // First transfer acquires the lock
    handleWSUpgrade(wss, req, socket1 as unknown as Duplex, Buffer.alloc(0), jest.fn(), strapi);
    expect(strapi.db.lifecycles.disable).toHaveBeenCalledTimes(1);

    // Second overlapping transfer is rejected with 409 Conflict
    handleWSUpgrade(wss, req, socket2 as unknown as Duplex, Buffer.alloc(0), jest.fn(), strapi);
    expect(socket2.end).toHaveBeenCalledTimes(1);
    expect(socket2.destroy).not.toHaveBeenCalled();
    expect(socket2.getOutput()).toContain('HTTP/1.1 409 Conflict');
    expect(socket2.getOutput()).toContain('A data transfer is already in progress');
    expect(strapi.db.lifecycles.disable).toHaveBeenCalledTimes(1);

    // Once first transfer closes, lifecycles re-enable and a new transfer succeeds
    ws1.emit('close');
    expect(strapi.db.lifecycles.enable).toHaveBeenCalledTimes(1);

    handleWSUpgrade(wss, req, socket3 as unknown as Duplex, Buffer.alloc(0), jest.fn(), strapi);
    expect(strapi.db.lifecycles.disable).toHaveBeenCalledTimes(2);

    ws3.emit('close');
    expect(strapi.db.lifecycles.enable).toHaveBeenCalledTimes(2);
  });

  test('confirm() rejects cleanly when WebSocket closes before confirmation arrives', async () => {
    const { strapi } = createMockStrapi();
    const ws = createMockWs();

    let capturedProto: { confirm: (msg: unknown) => Promise<unknown> } | undefined;

    const createHandler = handlerControllerFactory((proto) => {
      capturedProto = proto;
      return {};
    });

    // Spy on WebSocketServer.prototype.handleUpgrade to inject our mock ws
    const { WebSocketServer: WSServer } = await import('ws');
    const handleUpgradeSpy = jest
      .spyOn(WSServer.prototype, 'handleUpgrade')
      .mockImplementation((req, _socket, _head, onUpgrade) => {
        onUpgrade(ws as unknown as WebSocket, req);
      });

    try {
      const upgradeHandler = createHandler({
        strapi,
        verify: jest.fn().mockResolvedValue(undefined),
      });

      const socket = createMockSocket();
      const req = { headers: { upgrade: 'websocket' } } as unknown as IncomingMessage;

      await upgradeHandler(req, socket as unknown as Duplex, Buffer.alloc(0));

      expect(capturedProto).toBeDefined();
      const confirmPromise = capturedProto!.confirm({ hello: 'world' });

      // Simulate unexpected WebSocket close before response arrives
      ws.emit('close');

      await expect(confirmPromise).rejects.toThrow(/closed before confirmation/i);
    } finally {
      handleUpgradeSpy.mockRestore();
    }
  });
});
