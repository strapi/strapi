import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { Core, Modules } from '@strapi/types';
import { strapi as dataTransferStrapi } from '@strapi/data-transfer';
import { errors } from '@strapi/utils';
import dataTransferAuthStrategy from '../../strategies/data-transfer';
import { getService } from '../../utils';

const {
  remote: {
    constants: { TRANSFER_PATH },
    handlers: { createPushController, createPullController },
  },
} = dataTransferStrapi;

const { UnauthorizedError, ForbiddenError } = errors;

type TransferMethod = dataTransferStrapi.remote.constants.TransferMethod;
type AuthResult = Awaited<ReturnType<typeof dataTransferAuthStrategy.authenticateHeader>>;

const writeUpgradeError = (
  socket: Duplex,
  statusCode: number,
  message: string,
  details: Record<string, unknown> = {}
) => {
  if (socket.destroyed || !socket.writable) {
    return;
  }

  const statusText = http.STATUS_CODES[statusCode] ?? 'Error';
  const body = JSON.stringify({
    data: null,
    error: {
      status: statusCode,
      name: `${statusText.replace(/\s+/g, '')}Error`,
      message,
      details,
    },
  });

  socket.write(
    [
      `HTTP/1.1 ${statusCode} ${statusText}`,
      'Content-Type: application/json; charset=utf-8',
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Connection: close',
      '',
      body,
    ].join('\r\n')
  );
  socket.destroy();
};

const createTransferUpgradeHandler = (
  strapi: Core.Strapi,
  scope: TransferMethod
): Modules.Server.UpgradeHandler => {
  const authByRequest = new WeakMap<http.IncomingMessage, AuthResult>();

  const verify = async (req: http.IncomingMessage, requestedScope: TransferMethod = scope) => {
    let auth = authByRequest.get(req);
    if (!auth) {
      auth = await dataTransferAuthStrategy.authenticateHeader(req.headers.authorization);
      authByRequest.set(req, auth);
    }

    if (!auth.authenticated) {
      throw auth.error ?? new UnauthorizedError();
    }

    await dataTransferAuthStrategy.verify(auth, { scope: [requestedScope] });
  };

  const wsHandler =
    scope === 'push' ? createPushController({ verify }) : createPullController({ verify });

  return async (req, socket, head) => {
    const transferUtils = getService('transfer').utils;
    const { hasValidTokenSalt, isRemoteTransferEnabled } = transferUtils;

    if (!isRemoteTransferEnabled()) {
      if (strapi.config.get('server.transfer.remote.enabled') === false) {
        writeUpgradeError(socket, 404, 'Not Found');
        return;
      }

      if (!hasValidTokenSalt()) {
        writeUpgradeError(
          socket,
          501,
          'The server configuration for data transfer is invalid. Please contact your server administrator.',
          { code: 'INVALID_TOKEN_SALT' }
        );
        return;
      }

      writeUpgradeError(
        socket,
        500,
        'Unexpected error while trying to access a data transfer route'
      );
      return;
    }

    try {
      await verify(req, scope);
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        writeUpgradeError(socket, 401, error.message || 'Unauthorized');
        return;
      }
      if (error instanceof ForbiddenError) {
        writeUpgradeError(socket, 403, error.message || 'Forbidden');
        return;
      }
      strapi.log.error(error);
      writeUpgradeError(socket, 500, 'Internal Server Error');
      return;
    }

    await wsHandler(req, socket, head);
  };
};

export const registerDataTransferUpgradeHandlers = ({ strapi }: { strapi: Core.Strapi }) => {
  strapi.server.upgrade(
    `/admin${TRANSFER_PATH}/push`,
    createTransferUpgradeHandler(strapi, 'push')
  );
  strapi.server.upgrade(
    `/admin${TRANSFER_PATH}/pull`,
    createTransferUpgradeHandler(strapi, 'pull')
  );
};

export default {
  registerDataTransferUpgradeHandlers,
};
