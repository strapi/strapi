import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';

import { createDispatcher } from '../utils';

class FakeSocket extends EventEmitter {
  send = jest.fn((_raw: string, callback?: (error?: Error) => void) => {
    callback?.();
  });
}

const asWebSocket = (socket: FakeSocket) => socket as unknown as WebSocket;

describe('createDispatcher', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('clears the retry timer and listeners when retries are exhausted', async () => {
    const socket = new FakeSocket();
    const dispatcher = createDispatcher(asWebSocket(socket), {
      retryMessageMaxRetries: 1,
      retryMessageTimeout: 100,
    });

    const promise = dispatcher.dispatch({ type: 'command', command: 'ping' } as never);
    const rejection = expect(promise).rejects.toThrow('Request timed out');

    await jest.advanceTimersByTimeAsync(300);
    await rejection;

    expect(socket.send).toHaveBeenCalledTimes(3);
    expect(jest.getTimerCount()).toBe(0);
    expect(socket.listenerCount('message')).toBe(0);
    expect(socket.listenerCount('close')).toBe(0);
  });

  test('rejects and cleans up when the socket closes before a response', async () => {
    const socket = new FakeSocket();
    const dispatcher = createDispatcher(asWebSocket(socket));

    const promise = dispatcher.dispatch({ type: 'command', command: 'ping' } as never);
    const rejection = expect(promise).rejects.toThrow('WebSocket connection closed');

    socket.emit('close');
    await rejection;

    expect(jest.getTimerCount()).toBe(0);
    expect(socket.listenerCount('message')).toBe(0);
    expect(socket.listenerCount('close')).toBe(0);
  });

  test('clears the retry timer and listeners after a successful response', async () => {
    const socket = new FakeSocket();
    const dispatcher = createDispatcher(asWebSocket(socket));

    const promise = dispatcher.dispatch({ type: 'command', command: 'ping' } as never);
    const payload = JSON.parse(socket.send.mock.calls[0][0]);

    socket.emit('message', Buffer.from(JSON.stringify({ uuid: payload.uuid, data: { ok: true } })));

    await expect(promise).resolves.toEqual({ ok: true });
    expect(jest.getTimerCount()).toBe(0);
    expect(socket.listenerCount('message')).toBe(0);
    expect(socket.listenerCount('close')).toBe(0);
  });

  test('ignores responses for another message until its own response arrives', async () => {
    const socket = new FakeSocket();
    const dispatcher = createDispatcher(asWebSocket(socket));

    const promise = dispatcher.dispatch({ type: 'command', command: 'ping' } as never);
    const payload = JSON.parse(socket.send.mock.calls[0][0]);

    socket.emit('message', Buffer.from(JSON.stringify({ uuid: 'other', data: { ok: false } })));
    expect(socket.listenerCount('message')).toBe(1);
    socket.emit('message', Buffer.from(JSON.stringify({ uuid: payload.uuid, data: { ok: true } })));

    await expect(promise).resolves.toEqual({ ok: true });
    expect(socket.listenerCount('message')).toBe(0);
  });
});
