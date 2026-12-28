import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { Core, Modules } from '@strapi/types';
import { strapi as dataTransferStrapi } from '@strapi/data-transfer';
import { errors } from '@strapi/utils';
import dataTransferAuthStrategy from '../../strategies/data-transfer';

const {
  remote: {
    constants: { TRANSFER_PATH },
    handlers: { createPushController, createPullController },
  },
} = dataTransferStrapi;

const { UnauthorizedError, ForbiddenError } = errors;

type TransferMethod = dataTransferStrapi.remote.constants.TransferMethod;
type AuthResult = Awaited<ReturnType<typeof dataTransferAuthStrategy.authenticateHeader>>;

const UPGRADE_ERROR_DESTROY_TIMEOUT_MS = 2000;
const AUTH_RATE_LIMIT_WINDOW_MS = 60_000;
const AUTH_RATE_LIMIT_MAX_FAILURES = 20;
const AUTH_RATE_LIMIT_MAX_ENTRIES = 10_000;

interface FailedAuthRateLimiter {
  isRateLimited(ip: string, now?: number): boolean;
  recordFailure(ip: string, now?: number): void;
}

const createFailedAuthRateLimiter = ({
  windowMs = AUTH_RATE_LIMIT_WINDOW_MS,
  maxFailures = AUTH_RATE_LIMIT_MAX_FAILURES,
  maxEntries = AUTH_RATE_LIMIT_MAX_ENTRIES,
} = {}): FailedAuthRateLimiter => {
  const attemptsByIp = new Map<string, number[]>();

  const prune = (ip: string, now: number): number[] => {
    const existing = attemptsByIp.get(ip);
    if (!existing) {
      return [];
    }

    const cutoff = now - windowMs;
    const recent = existing.filter((timestamp) => timestamp > cutoff);

    if (recent.length === 0) {
      attemptsByIp.delete(ip);
    } else if (recent.length !== existing.length) {
      attemptsByIp.set(ip, recent);
    }

    return recent;
  };

  return {
    isRateLimited(ip: string, now = Date.now()): boolean {
      return prune(ip, now).length >= maxFailures;
    },

    recordFailure(ip: string, now = Date.now()): void {
      const recent = prune(ip, now);
      recent.push(now);
      attemptsByIp.set(ip, recent);

      if (attemptsByIp.size > maxEntries) {
        const cutoff = now - windowMs;
        for (const [key, timestamps] of attemptsByIp) {
          if (timestamps.every((timestamp) => timestamp <= cutoff)) {
            attemptsByIp.delete(key);
          }
        }
        while (attemptsByIp.size > maxEntries) {
          const oldestKey = attemptsByIp.keys().next().value;
          if (oldestKey === undefined) {
            break;
          }
          attemptsByIp.delete(oldestKey);
        }
      }
    },
  };
};

const isProxyTrusted = (strapi: Core.Strapi): boolean => {
  const proxyConfig = strapi.config.get<boolean | { trust?: boolean; koa?: boolean }>(
    'server.proxy'
  );

  if (typeof proxyConfig === 'boolean') {
    return proxyConfig;
  }

  return Boolean(proxyConfig?.trust ?? proxyConfig?.koa);
};

const getProxyIpHeader = (strapi: Core.Strapi): string => {
  const proxyConfig = strapi.config.get<boolean | { ipHeader?: string }>('server.proxy');
  if (proxyConfig && typeof proxyConfig === 'object' && typeof proxyConfig.ipHeader === 'string') {
    return proxyConfig.ipHeader.toLowerCase();
  }

  return 'x-forwarded-for';
};

const resolveClientIp = (req: http.IncomingMessage, strapi: Core.Strapi): string => {
  if (isProxyTrusted(strapi)) {
    const headerName = getProxyIpHeader(strapi);
    const headerValue = req.headers[headerName];
    const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (typeof raw === 'string' && raw.trim().length > 0) {
      const firstIp = raw.split(',')[0]?.trim();
      if (firstIp) {
        return firstIp;
      }
    }
  }

  return req.socket?.remoteAddress || 'unknown';
};

const sanitizePathForLog = (url: string | undefined, fallback: string): string => {
  return (url ?? fallback)
    .split('?')[0]
    .replace(/[\r\n\t]/g, '')
    .slice(0, 200);
};

const writeUpgradeError = (
  socket: Duplex,
  statusCode: number,
  message: string,
  details: Record<string, unknown> = {},
  extraHeaders: Record<string, string> = {}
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

  const payload = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    ...Object.entries(extraHeaders).map(([key, value]) => `${key}: ${value}`),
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

const createTransferUpgradeHandler = (
  strapi: Core.Strapi,
  scope: TransferMethod,
  rateLimiter: FailedAuthRateLimiter
): Modules.Server.UpgradeHandler => {
  const authByRequest = new WeakMap<http.IncomingMessage, AuthResult>();
  const routePath = `/admin${TRANSFER_PATH}/${scope}`;

  const verify = async (req: http.IncomingMessage, requestedScope: TransferMethod = scope) => {
    let auth = authByRequest.get(req);
    if (!auth) {
      auth = await dataTransferAuthStrategy.authenticateHeader(req.headers.authorization, strapi);
      authByRequest.set(req, auth);
    }

    if (!auth.authenticated) {
      throw auth.error ?? new UnauthorizedError();
    }

    await dataTransferAuthStrategy.verify(auth, { scope: [requestedScope] });
  };

  const wsHandler =
    scope === 'push'
      ? createPushController({ strapi, verify })
      : createPullController({ strapi, verify });

  return async (req, socket, head) => {
    const clientIp = resolveClientIp(req, strapi);
    const logPath = sanitizePathForLog(req.url, routePath);

    strapi.log.http(`WS UPGRADE ${logPath} (${clientIp}) attempt`);

    const reject = (
      statusCode: number,
      message: string,
      details: Record<string, unknown> = {},
      extraHeaders: Record<string, string> = {}
    ) => {
      strapi.log.http(`WS UPGRADE ${logPath} (${clientIp}) rejected (${statusCode})`);
      writeUpgradeError(socket, statusCode, message, details, extraHeaders);
    };

    const transferUtils = strapi.service('admin::transfer').utils;
    const { hasValidTokenSalt, isRemoteTransferEnabled } = transferUtils;

    if (!isRemoteTransferEnabled()) {
      if (strapi.config.get('server.transfer.remote.enabled') === false) {
        reject(404, 'Not Found');
        return;
      }

      if (!hasValidTokenSalt()) {
        reject(
          501,
          'The server configuration for data transfer is invalid. Please contact your server administrator.',
          { code: 'INVALID_TOKEN_SALT' }
        );
        return;
      }

      reject(500, 'Unexpected error while trying to access a data transfer route');
      return;
    }

    if (rateLimiter.isRateLimited(clientIp)) {
      reject(
        429,
        'Too many failed authentication attempts. Please try again later.',
        {},
        { 'Retry-After': String(Math.ceil(AUTH_RATE_LIMIT_WINDOW_MS / 1000)) }
      );
      return;
    }

    try {
      await verify(req, scope);
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        rateLimiter.recordFailure(clientIp);
        reject(401, error.message || 'Unauthorized');
        return;
      }
      if (error instanceof ForbiddenError) {
        rateLimiter.recordFailure(clientIp);
        reject(403, error.message || 'Forbidden');
        return;
      }
      strapi.log.error(error);
      reject(500, 'Internal Server Error');
      return;
    }

    await wsHandler(req, socket, head);
  };
};

export const registerDataTransferUpgradeHandlers = ({ strapi }: { strapi: Core.Strapi }) => {
  const rateLimiter = createFailedAuthRateLimiter();

  strapi.server.upgrade(
    `/admin${TRANSFER_PATH}/push`,
    createTransferUpgradeHandler(strapi, 'push', rateLimiter)
  );
  strapi.server.upgrade(
    `/admin${TRANSFER_PATH}/pull`,
    createTransferUpgradeHandler(strapi, 'pull', rateLimiter)
  );
};

export default {
  registerDataTransferUpgradeHandlers,
};
