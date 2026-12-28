import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomUUID } from 'crypto';
import type { Core } from '@strapi/types';
import type { RawData, ServerOptions } from 'ws';
import { WebSocket, WebSocketServer } from 'ws';

import type { Handler, TransferState } from './abstract';
import type { Protocol } from '../../../types';
import { ProviderError, ProviderTransferError } from '../../../errors/providers';
import { VALID_TRANSFER_COMMANDS, ValidTransferCommand } from './constants';
import { TransferMethod } from '../constants';
import { createDiagnosticReporter } from '../../../utils/diagnostic';
import { stringifyTransferWebSocketPayload } from '../../../utils/transfer-websocket-json';

type WSCallback = (client: WebSocket, request: IncomingMessage, release: () => void) => void;

export type UpgradeHandler = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer
) => void | Promise<void>;

export interface HandlerOptions {
  strapi?: Core.Strapi;
  verify: (req: IncomingMessage, scope?: TransferMethod) => Promise<void>;
  server?: ServerOptions;
}

export const transformUpgradeHeader = (header = '') => {
  return header.split(',').map((s) => s.trim().toLowerCase());
};

const UPGRADE_ERROR_DESTROY_TIMEOUT_MS = 2000;

const writeUpgradeError = (
  socket: Duplex,
  statusCode: number,
  message: string,
  details: Record<string, unknown> = {}
) => {
  if (socket.destroyed || !socket.writable) {
    return;
  }

  const statusText = STATUS_CODES[statusCode] ?? 'Error';
  const body = JSON.stringify({
    data: null,
    error: {
      status: statusCode,
      name: `${statusText.replace(/\s+/g, '')}Error`,
      message,
      details,
    },
  });

  const payload = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    '',
    body,
  ].join('\r\n');

  socket.end(payload);
  const timer = setTimeout(() => {
    if (!socket.destroyed) {
      socket.destroy();
    }
  }, UPGRADE_ERROR_DESTROY_TIMEOUT_MS);
  timer.unref?.();
};

const disableSocketTimeout = (socket: Duplex | null | undefined) => {
  if (socket && 'setTimeout' in socket && typeof socket.setTimeout === 'function') {
    socket.setTimeout(0);
  }
};

const activeTransfers = new WeakSet<Core.Strapi>();
let fallbackActiveTransfer = false;

const tryAcquireTransferLock = (strapi?: Core.Strapi): boolean => {
  if (strapi) {
    if (activeTransfers.has(strapi)) {
      return false;
    }
    activeTransfers.add(strapi);
    return true;
  }

  if (fallbackActiveTransfer) {
    return false;
  }
  fallbackActiveTransfer = true;
  return true;
};

const releaseTransferLock = (strapi?: Core.Strapi): void => {
  if (strapi) {
    activeTransfers.delete(strapi);
  } else {
    fallbackActiveTransfer = false;
  }
};

/**
 * Make sure that the upgrade header is a valid websocket one
 */
export const assertValidHeader = (req: IncomingMessage, strapi?: Core.Strapi) => {
  // if it's exactly what we expect, it's fine
  if (req.headers.upgrade === 'websocket') {
    return;
  }

  // check if it could be an array that still includes websocket
  const upgradeHeader = transformUpgradeHeader(req.headers.upgrade);

  // Sanitize user input before writing it to our logs
  const logSafeUpgradeHeader = JSON.stringify(req.headers.upgrade)
    ?.replace(/[^a-z0-9\s.,|]/gi, '')
    .substring(0, 50);

  if (!upgradeHeader.includes('websocket')) {
    throw new Error(
      `Transfer Upgrade header expected 'websocket', found '${logSafeUpgradeHeader}'. Please ensure that your server or proxy is not modifying the Upgrade header.`
    );
  }

  /**
   * If there's more than expected but it still includes websocket, in theory it could still work
   * and could be necessary for their certain configurations, so we'll allow it to proceed but
   * log the unexpected behaviour in case it helps debug an issue
   * */
  strapi?.log?.info(
    `Transfer Upgrade header expected only 'websocket', found unexpected values: ${logSafeUpgradeHeader}`
  );
};

export const isDataTransferMessage = (message: unknown): message is Protocol.Client.Message => {
  if (!message || typeof message !== 'object') {
    return false;
  }

  const { uuid, type } = message as Record<string, unknown>;

  if (typeof uuid !== 'string' || typeof type !== 'string') {
    return false;
  }

  if (!['command', 'transfer'].includes(type)) {
    return false;
  }

  return true;
};

/**
 * Handle the upgrade to ws connection
 */
export const handleWSUpgrade = (
  wss: WebSocketServer,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  callback: WSCallback,
  strapi?: Core.Strapi
) => {
  assertValidHeader(req, strapi);

  if (!tryAcquireTransferLock(strapi)) {
    strapi?.log?.warn(
      '[Data transfer] Rejecting concurrent transfer upgrade request while another transfer is active'
    );
    writeUpgradeError(socket, 409, 'A data transfer is already in progress');
    return;
  }

  // Disable timeout strictly on this upgraded socket (never mutate shared httpServer timeouts)
  disableSocketTimeout(socket);

  let released = false;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    try {
      strapi?.db?.lifecycles?.enable();
      strapi?.log?.info('[Data transfer] Restoring lifecycle hooks');
    } finally {
      releaseTransferLock(strapi);
    }
  };

  try {
    wss.handleUpgrade(req, socket, head, (client, request) => {
      if (!client) {
        releaseTransferLock(strapi);
        // If the WebSocket upgrade failed, destroy the socket to avoid hanging
        socket.destroy();
        return;
      }

      disableSocketTimeout(socket);
      disableSocketTimeout(request.socket);

      try {
        strapi?.db?.lifecycles?.disable();
        strapi?.log?.info('[Data transfer] Disabling lifecycle hooks');
      } catch (err) {
        releaseTransferLock(strapi);
        client.terminate();
        socket.destroy();
        throw err;
      }

      // If caller does not accept the release callback, automatically release on close
      if (callback.length < 3) {
        client.once('close', release);
      }

      // Create a connection between the client & the server
      wss.emit('connection', client, req);

      // Invoke the ws callback
      try {
        callback(client, request, release);
      } catch (err) {
        release();
        client.terminate();
        throw err;
      }
    });
  } catch (err) {
    releaseTransferLock(strapi);
    throw err;
  }
};

// Protocol related functions

export const handlerControllerFactory =
  <T extends Partial<Handler>>(implementation: (proto: Handler) => T) =>
  (options: HandlerOptions): UpgradeHandler => {
    const { strapi, verify, server: serverOptions } = options ?? {};

    const wss = new WebSocketServer({ ...serverOptions, noServer: true });

    return async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const cb: WSCallback = (ws, _request, release) => {
        const state: TransferState = { id: undefined };
        const messageUUIDs = new Set<string>();
        const diagnostics = createDiagnosticReporter();

        const cannotRespondHandler = (err: unknown) => {
          strapi?.log?.error(
            '[Data transfer] Cannot send error response to client, closing connection'
          );
          strapi?.log?.error(err);
          try {
            ws.terminate();
            socket.destroy();
          } catch {
            strapi?.log?.error('[Data transfer] Failed to close socket on error');
          }
        };

        const prototype: Handler = {
          // Transfer ID
          get transferID() {
            return state.id;
          },

          set transferID(id) {
            state.id = id;
          },

          // Started at
          get startedAt() {
            return state.startedAt;
          },

          set startedAt(timestamp) {
            state.startedAt = timestamp;
          },

          get response() {
            return state.response;
          },

          set response(response) {
            state.response = response;
          },

          get diagnostics() {
            return diagnostics;
          },

          addUUID(uuid) {
            messageUUIDs.add(uuid);
          },

          hasUUID(uuid) {
            return messageUUIDs.has(uuid);
          },

          isTransferStarted() {
            return this.transferID !== undefined && this.startedAt !== undefined;
          },

          assertValidTransfer() {
            const isStarted = this.isTransferStarted();

            if (!isStarted) {
              throw new Error('Invalid Transfer Process');
            }
          },

          assertValidTransferCommand(command: ValidTransferCommand) {
            const isDefined = typeof this[command] === 'function';
            const isValidTransferCommand = VALID_TRANSFER_COMMANDS.includes(command);

            if (!isDefined || !isValidTransferCommand) {
              throw new Error('Invalid transfer command');
            }
          },

          async respond(uuid, e, data) {
            let details = {};
            return new Promise<void>((resolve, reject) => {
              if (!uuid && !e) {
                reject(new Error('Missing uuid for this message'));
                return;
              }

              this.response = {
                uuid,
                data,
                e,
              };

              if (e instanceof ProviderError) {
                details = e.details;
              }

              const envelope: Record<string, unknown> = {
                uuid,
                data: data ?? null,
                error: e
                  ? {
                      code: e?.name ?? 'ERR',
                      message: e?.message,
                      details,
                    }
                  : null,
              };

              const payload = stringifyTransferWebSocketPayload(envelope);

              this.send(payload, (error) => (error ? reject(error) : resolve()));
            });
          },

          send(message, cb) {
            ws.send(message, cb);
          },
          confirm(message) {
            return new Promise((resolve, reject) => {
              if (ws.readyState !== WebSocket.OPEN) {
                reject(new Error('WebSocket connection is closed'));
                return;
              }

              const uuid = randomUUID();
              const payload = stringifyTransferWebSocketPayload({ uuid, data: message });

              let settled = false;

              const cleanupListeners = () => {
                ws.off('message', onResponse);
                ws.off('close', onClose);
                ws.off('error', onError);
              };

              const finishResolve = (value: any) => {
                if (settled) {
                  return;
                }
                settled = true;
                cleanupListeners();
                resolve(value);
              };

              const finishReject = (err: Error) => {
                if (settled) {
                  return;
                }
                settled = true;
                cleanupListeners();
                reject(err);
              };

              const onClose = () => {
                finishReject(
                  new Error('WebSocket connection closed before confirmation was received')
                );
              };

              const onError = (err: Error) => {
                finishReject(err instanceof Error ? err : new Error(String(err)));
              };

              const onResponse = (raw: RawData) => {
                try {
                  const response = JSON.parse(raw.toString());

                  if (response.uuid === uuid) {
                    finishResolve(response.data ?? null);
                  }
                } catch {
                  // Ignore frames unrelated to this confirmation or malformed JSON
                }
              };

              ws.on('message', onResponse);
              ws.once('close', onClose);
              ws.once('error', onError);

              this.send(payload, (error) => {
                if (error) {
                  finishReject(error);
                }
              });
            });
          },

          async executeAndRespond(uuid, fn) {
            try {
              const response = await fn();
              await this.respond(uuid, null, response);
            } catch (e) {
              if (e instanceof Error) {
                await this.respond(uuid, e).catch(cannotRespondHandler);
              } else if (typeof e === 'string') {
                await this.respond(uuid, new ProviderTransferError(e)).catch(cannotRespondHandler);
              } else {
                await this.respond(
                  uuid,
                  new ProviderTransferError('Unexpected error', {
                    error: e,
                  })
                ).catch(cannotRespondHandler);
              }
            }
          },

          cleanup() {
            this.transferID = undefined;
            this.startedAt = undefined;
            this.response = undefined;
          },

          teardown() {
            this.cleanup();
          },

          verifyAuth(scope?: TransferMethod) {
            return verify(req, scope);
          },

          // Transfer commands
          init() {},
          end() {},
          status() {},

          // Default prototype implementation for events
          onMessage() {},
          onError() {},
          onClose() {},
          onInfo() {},
          onWarning() {},
        };

        const handler: Handler = Object.assign(Object.create(prototype), implementation(prototype));

        // Bind ws events to handler methods
        ws.on('close', async (...args) => {
          try {
            await handler.onClose(...args);
          } catch (err) {
            strapi?.log?.error('[Data transfer] Uncaught error closing connection');
            strapi?.log?.error(err);
            cannotRespondHandler(err);
          } finally {
            release();
          }
        });
        ws.on('error', async (...args) => {
          try {
            await handler.onError(...args);
          } catch (err) {
            strapi?.log?.error('[Data transfer] Uncaught error in error handling');
            strapi?.log?.error(err);
            cannotRespondHandler(err);
          }
        });
        ws.on('message', async (...args) => {
          try {
            await handler.onMessage(...args);
          } catch (err) {
            strapi?.log?.error('[Data transfer] Uncaught error in message handling');
            strapi?.log?.error(err);
            cannotRespondHandler(err);
          }
        });

        diagnostics.onDiagnostic((diagnostic) => {
          const uuid = randomUUID();
          const payload = JSON.stringify({
            diagnostic,
            uuid,
          });

          handler.send(payload);
        });
      };

      try {
        handleWSUpgrade(wss, req, socket, head, cb, strapi);
      } catch (err) {
        strapi?.log?.error('[Data transfer] Error in websocket upgrade request');
        strapi?.log?.error(err);
        writeUpgradeError(socket, 400, 'Bad Request');
      }
    };
  };
