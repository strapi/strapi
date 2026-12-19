import type { WebSocket } from 'ws';

/**
 * Closes `ws` and resolves once it is closed. Resolves at once when there is no socket or it is
 * already closed, and only waits for the `close` event when a close is already in progress.
 */
export const closeWebSocket = (ws: WebSocket | null | undefined): Promise<void> =>
  new Promise<void>((resolve) => {
    if (!ws || ws.readyState === ws.CLOSED) {
      resolve();
      return;
    }

    ws.once('close', () => resolve());

    if (ws.readyState !== ws.CLOSING) {
      ws.close();
    }
  });
