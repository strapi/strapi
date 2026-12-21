import { once } from 'events';
import type { AddressInfo } from 'net';
import { WebSocket, WebSocketServer } from 'ws';

import { createRemoteStrapiSourceProvider } from '../remote-source';
import { createRemoteStrapiDestinationProvider } from '../remote-destination';

describe('Remote providers close()', () => {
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

  const createDispatcherMock = () => ({
    dispatchTransferAction: jest.fn().mockResolvedValue(null),
    dispatchCommand: jest.fn().mockResolvedValue(null),
  });

  const providers = {
    source: () =>
      createRemoteStrapiSourceProvider({ url: new URL('http://localhost/admin'), auth: undefined }),
    destination: () =>
      createRemoteStrapiDestinationProvider({
        url: new URL('http://localhost/admin'),
        auth: undefined,
        strategy: 'restore',
      }),
  };

  describe.each(Object.entries(providers))('%s', (_name, createProvider) => {
    const setup = async (dispatcher = createDispatcherMock()) => {
      const provider = createProvider();
      const { ws, serverSocket } = await connect();
      Object.assign(provider, { ws, dispatcher, transferID: 'transfer-id' });

      return { provider, ws, serverSocket };
    };

    test('closes the websocket so the server sees the disconnect', async () => {
      const { provider, ws, serverSocket } = await setup();
      const serverClosed = once(serverSocket, 'close');

      await provider.close();

      expect(ws.readyState).toBe(WebSocket.CLOSED);
      await serverClosed;
      expect(wss.clients.size).toBe(0);
    });

    test('closes the websocket even when the remote close fails', async () => {
      const dispatcher = createDispatcherMock();
      dispatcher.dispatchTransferAction.mockRejectedValue(new Error('remote close failed'));
      const { provider, ws, serverSocket } = await setup(dispatcher);
      const serverClosed = once(serverSocket, 'close');

      await expect(provider.close()).rejects.toThrow('remote close failed');

      expect(ws.readyState).toBe(WebSocket.CLOSED);
      await serverClosed;
    });

    test('resolves when the server already closed the websocket', async () => {
      const { provider, ws, serverSocket } = await setup();
      const clientClosed = once(ws, 'close');
      serverSocket.close();
      await clientClosed;
      const close = jest.spyOn(ws, 'close');

      await expect(provider.close()).resolves.toBeUndefined();
      expect(close).not.toHaveBeenCalled();
    });

    test('waits for a close already in progress', async () => {
      const { provider, ws } = await setup();
      ws.close();
      expect(ws.readyState).toBe(WebSocket.CLOSING);

      await provider.close();

      expect(ws.readyState).toBe(WebSocket.CLOSED);
    });
  });
});
