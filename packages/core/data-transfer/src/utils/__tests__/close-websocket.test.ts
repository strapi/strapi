import { once } from 'events';
import type { AddressInfo } from 'net';
import { WebSocket, WebSocketServer } from 'ws';

import { closeWebSocket } from '../close-websocket';

describe('closeWebSocket', () => {
  let wss: WebSocketServer;

  beforeEach(async () => {
    wss = new WebSocketServer({ port: 0 });
    await once(wss, 'listening');
  });

  afterEach(async () => {
    wss.clients.forEach((client) => client.terminate());
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  });

  const connect = async () => {
    const { port } = wss.address() as AddressInfo;
    const serverSide = once(wss, 'connection');
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await once(ws, 'open');
    const [serverSocket] = (await serverSide) as [WebSocket];

    return { ws, serverSocket };
  };

  test('closes an open socket, so the server sees the close', async () => {
    const { ws, serverSocket } = await connect();
    const serverClosed = once(serverSocket, 'close');

    await closeWebSocket(ws);
    await serverClosed;

    expect(ws.readyState).toBe(WebSocket.CLOSED);
    expect(wss.clients.size).toBe(0);
  });

  test('resolves at once for a missing or an already closed socket', async () => {
    await expect(closeWebSocket(undefined)).resolves.toBeUndefined();
    await expect(closeWebSocket(null)).resolves.toBeUndefined();

    const { ws } = await connect();
    await closeWebSocket(ws);
    const close = jest.spyOn(ws, 'close');

    await expect(closeWebSocket(ws)).resolves.toBeUndefined();
    expect(close).not.toHaveBeenCalled();
  });

  test('waits for a close already in progress without closing again', async () => {
    const { ws } = await connect();
    ws.close();
    expect(ws.readyState).toBe(WebSocket.CLOSING);
    const close = jest.spyOn(ws, 'close');

    const closing = closeWebSocket(ws);
    // ws itself may call close() again when the server answers, so only check the helper's call
    expect(close).not.toHaveBeenCalled();

    await closing;
    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });
});
