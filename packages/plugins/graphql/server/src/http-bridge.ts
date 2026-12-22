import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GraphQLProviderInstance, StrapiGraphQLContext } from './providers/types';

export const DEFAULT_MAX_BODY_SIZE = 1024 * 1024; // 1 MB

/**
 * Minimal structural shape of Strapi's current HTTP route context.
 * Uses only Node's built-in http/stream types and Web Fetch APIs — zero Koa package imports.
 *
 * Transitional bridge: once @strapi/core adopts Strapi's framework-agnostic `HttpContext` /
 * Fetch-native HTTP server and `users-permissions` GraphQL mutations call services directly,
 * this file can be deleted and `provider.fetch()` mounted on `strapi.server.route()` without
 * changing the provider contract.
 */
export interface StrapiHttpRouteContext {
  request: {
    method: string;
    url: string;
    protocol?: string;
    header: Record<string, string | string[] | undefined>;
    body?: unknown;
  };
  req: IncomingMessage;
  res: ServerResponse;
  state: Record<string, unknown>;
  status: number;
  body: unknown;
  set(field: string, val: string | string[]): void;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload Too Large');
    this.name = 'PayloadTooLargeError';
  }
}

class InvalidRequestUrlError extends Error {
  constructor() {
    super('Bad Request: Invalid URL');
    this.name = 'InvalidRequestUrlError';
  }
}

const parseProtocol = (raw: string | null): 'http' | 'https' => {
  if (!raw) {
    return 'http';
  }
  const first = raw.split(',')[0]?.trim().toLowerCase();
  return first === 'https' ? 'https' : 'http';
};

const readBodyStream = async (
  req: IncomingMessage,
  maxBodySize: number
): Promise<Uint8Array | undefined> => {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBodySize) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }

  return chunks.length > 0 ? new Uint8Array(Buffer.concat(chunks)) : undefined;
};

export const buildWebRequest = async (
  ctx: StrapiHttpRouteContext,
  signal: AbortSignal,
  maxBodySize = DEFAULT_MAX_BODY_SIZE
): Promise<Request> => {
  const headers = new Headers();
  for (const [key, value] of Object.entries(ctx.request.header ?? {})) {
    if (key.startsWith(':')) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const v of value) {
        headers.append(key, v);
      }
    } else if (typeof value === 'string') {
      headers.set(key, value);
    }
  }

  const host = headers.get('host') ?? 'localhost';
  const protocol = parseProtocol(ctx.request.protocol ?? headers.get('x-forwarded-proto'));

  let url: string;
  try {
    url = new URL(ctx.request.url, `${protocol}://${host}`).toString();
  } catch {
    throw new InvalidRequestUrlError();
  }

  const method = ctx.request.method.toUpperCase();

  let body: string | Uint8Array | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const contentLengthHeader = headers.get('content-length');
    if (contentLengthHeader) {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > maxBodySize) {
        throw new PayloadTooLargeError();
      }
    }

    if (ctx.request.body !== undefined) {
      headers.delete('content-length');
      headers.delete('content-encoding');
      if (typeof ctx.request.body === 'string') {
        body = ctx.request.body;
      } else if (Buffer.isBuffer(ctx.request.body)) {
        body = new Uint8Array(ctx.request.body);
      } else if (ctx.request.body instanceof Uint8Array) {
        body = ctx.request.body;
      } else {
        body = JSON.stringify(ctx.request.body);
      }

      const bodyByteLength =
        typeof body === 'string' ? Buffer.byteLength(body, 'utf8') : body.byteLength;
      if (bodyByteLength > maxBodySize) {
        throw new PayloadTooLargeError();
      }
    } else if (ctx.req && typeof ctx.req[Symbol.asyncIterator] === 'function') {
      body = await readBodyStream(ctx.req, maxBodySize);
    }
  }

  return new Request(url, {
    method,
    headers,
    body,
    signal,
  });
};

export interface FetchBridgeOptions {
  maxBodySize?: number;
}

export const createFetchBridgeHandler = (
  provider: GraphQLProviderInstance,
  options: FetchBridgeOptions = {}
) => {
  const maxBodySize = options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;

  return async (ctx: StrapiHttpRouteContext): Promise<void> => {
    const abortController = new AbortController();
    const onClose = () => {
      if (!ctx.res.writableEnded) {
        abortController.abort();
      }
    };

    let streamingBody = false;

    ctx.res?.on?.('close', onClose);

    try {
      let request: Request;
      try {
        request = await buildWebRequest(ctx, abortController.signal, maxBodySize);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          ctx.status = 413;
          ctx.set('content-type', 'application/json');
          ctx.body = JSON.stringify({ errors: [{ message: 'Payload Too Large' }] });
          return;
        }
        if (err instanceof InvalidRequestUrlError) {
          ctx.status = 400;
          ctx.set('content-type', 'application/json');
          ctx.body = JSON.stringify({ errors: [{ message: 'Bad Request: Invalid URL' }] });
          return;
        }
        throw err;
      }

      const graphqlContext: StrapiGraphQLContext = {
        state: ctx.state,
        signal: abortController.signal,
        request,
        // Transitional Koa context for legacy users-permissions mutations & registered middlewares
        koaContext: ctx,
      };

      let response: Response;
      try {
        response = await provider.fetch(request, graphqlContext);
      } catch (err) {
        if (
          abortController.signal.aborted &&
          (err === abortController.signal.reason ||
            (err instanceof Error && err.name === 'AbortError'))
        ) {
          return;
        }
        throw err;
      }

      ctx.status = response.status;

      const setCookies =
        typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];

      response.headers.forEach((value, key) => {
        if (key.toLowerCase() === 'set-cookie') {
          return;
        }
        ctx.set(key, value);
      });

      if (setCookies.length > 0) {
        ctx.set('set-cookie', setCookies);
      }

      if (response.body) {
        const stream = Readable.fromWeb(response.body as unknown as WebReadableStream);
        if (!abortController.signal.aborted && typeof ctx.res?.once === 'function') {
          streamingBody = true;
          const onAbort = () => {
            stream.destroy();
          };
          const cleanup = () => {
            abortController.signal.removeEventListener('abort', onAbort);
            ctx.res?.off?.('close', onClose);
            ctx.res?.off?.('finish', cleanup);
            ctx.res?.off?.('close', cleanup);
          };
          abortController.signal.addEventListener('abort', onAbort, { once: true });
          ctx.res.once('finish', cleanup);
          ctx.res.once('close', cleanup);
        }
        ctx.body = stream;
      }
    } finally {
      if (!streamingBody) {
        ctx.res?.off?.('close', onClose);
      }
    }
  };
};
