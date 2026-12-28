import { EventEmitter } from 'node:events';
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeader,
  ServerResponse,
} from 'node:http';
import type { Http2ServerRequest, Http2ServerResponse } from 'node:http2';
import { Readable, Writable } from 'node:stream';
import type Koa from 'koa';

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

export interface BridgeSocketInfo {
  remoteAddress?: string;
  remoteFamily?: string;
  remotePort?: number;
  encrypted?: boolean;
}

export interface NodeBindingsEnv {
  incoming?: IncomingMessage | Http2ServerRequest;
  outgoing?: ServerResponse | Http2ServerResponse;
}

export interface KoaFetchHandlerOptions {
  /**
   * Optional mount base path (e.g. `'/cms'`). Validated and normalized at handler creation time.
   */
  basePath?: string;
  /**
   * Whether to require and strip `basePath` from incoming request pathnames (default: `true`).
   * Set to `false` when a host framework (such as Express) has already stripped the mount prefix.
   */
  stripBasePath?: boolean;
  /**
   * Optional callback to resolve client IP / TLS metadata from the incoming Fetch `Request`.
   */
  getClientInfo?: (request: Request) => { remoteAddress?: string; encrypted?: boolean } | undefined;
}

export const extractSocketInfo = (env: unknown): BridgeSocketInfo | undefined => {
  if (!env || typeof env !== 'object' || !('incoming' in env)) {
    return undefined;
  }

  const incoming = (env as NodeBindingsEnv).incoming;
  const socket = incoming?.socket as
    (IncomingMessage['socket'] & { encrypted?: boolean }) | undefined;

  if (!socket) {
    return undefined;
  }

  return {
    remoteAddress: socket.remoteAddress,
    remoteFamily: socket.remoteFamily,
    remotePort: socket.remotePort,
    encrypted: Boolean(socket.encrypted),
  };
};

/**
 * Validates and normalizes a mount `basePath` (e.g. `'cms/'` -> `'/cms'`, `'/'` -> `''`).
 * Throws an explicit `Error` on malformed paths, query/hash fragments, backslashes, duplicate
 * slashes, or `.` / `..` path traversal segments (including percent-encoded forms).
 */
export const normalizeBasePath = (basePath?: string): string => {
  if (basePath === undefined || basePath === '' || basePath === '/') {
    return '';
  }

  if (typeof basePath !== 'string') {
    throw new Error('Invalid basePath: expected a string');
  }

  if (basePath.trim() !== basePath || CONTROL_CHAR_REGEX.test(basePath)) {
    throw new Error(
      `Invalid basePath "${basePath}": must not contain leading/trailing whitespace or control characters`
    );
  }

  if (basePath.includes('?') || basePath.includes('#') || basePath.includes('\\')) {
    throw new Error(
      `Invalid basePath "${basePath}": must be a clean URL pathname without query, hash, or backslashes`
    );
  }

  const withLeading = basePath.startsWith('/') ? basePath : `/${basePath}`;

  if (withLeading.includes('//')) {
    throw new Error(`Invalid basePath "${basePath}": must not contain duplicate slashes`);
  }

  const stripped = withLeading.replace(/\/+$/, '');
  if (!stripped) {
    return '';
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(stripped);
  } catch {
    throw new Error(`Invalid basePath "${basePath}": contains malformed percent-encoding`);
  }

  if (
    CONTROL_CHAR_REGEX.test(decoded) ||
    decoded.includes('\\') ||
    decoded.includes('//') ||
    decoded.includes('?') ||
    decoded.includes('#')
  ) {
    throw new Error(
      `Invalid basePath "${basePath}": contains disallowed characters after decoding`
    );
  }

  const rawSegments = stripped.split('/').slice(1);
  const decodedSegments = decoded.split('/').slice(1);

  for (const segment of [...rawSegments, ...decodedSegments]) {
    if (segment === '.' || segment === '..') {
      throw new Error(`Invalid basePath "${basePath}": path traversal segments are not allowed`);
    }
  }

  return stripped;
};

/**
 * Canonicalizes duplicate slashes in `pathname` and strips `basePath` when configured.
 *
 * When `basePath` is non-empty and `stripBasePath !== false`, fails closed (`matched: false`)
 * if the canonical pathname neither equals `basePath` nor starts with `${basePath}/`.
 */
export const stripBasePathFromPathname = (
  pathname: string,
  basePath: string,
  stripBasePath = true
): { matched: boolean; strippedPathname: string } => {
  const canonicalPathname = pathname.replace(/\/{2,}/g, '/') || '/';
  const normalizedBasePath = normalizeBasePath(basePath);

  if (!normalizedBasePath || stripBasePath === false) {
    return { matched: true, strippedPathname: canonicalPathname };
  }

  if (canonicalPathname === normalizedBasePath) {
    return { matched: true, strippedPathname: '/' };
  }

  if (canonicalPathname.startsWith(`${normalizedBasePath}/`)) {
    return {
      matched: true,
      strippedPathname: canonicalPathname.slice(normalizedBasePath.length) || '/',
    };
  }

  return { matched: false, strippedPathname: canonicalPathname };
};

const createBasePathNotFoundResponse = (): Response =>
  new Response(
    JSON.stringify({
      data: null,
      error: {
        status: 404,
        name: 'NotFoundError',
        message: 'Not Found',
        details: {},
      },
    }),
    {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }
  );

/**
 * Strips a mount `basePath` prefix (e.g. `'/cms'`) from a Web Fetch `Request` URL while
 * preserving query string, method, headers, body stream, and `AbortSignal`.
 */
export const rewriteRequestBasePath = (
  request: Request,
  basePath: string,
  stripBasePath = true
): Request => {
  const normalizedBasePath = normalizeBasePath(basePath);
  if (!normalizedBasePath) {
    return request;
  }

  const parsed = new URL(request.url);
  const { matched, strippedPathname } = stripBasePathFromPathname(
    parsed.pathname,
    normalizedBasePath,
    stripBasePath
  );

  if (!matched || strippedPathname === parsed.pathname) {
    return request;
  }

  parsed.pathname = strippedPathname;

  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD' && request.body !== null;
  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers: request.headers,
    signal: request.signal,
  };

  if (hasBody) {
    init.body = request.body as unknown as RequestInit['body'];
    init.duplex = 'half';
  }

  return new Request(parsed.toString(), init);
};

const getAbortReason = (signal?: AbortSignal): unknown =>
  signal?.reason !== undefined
    ? signal.reason
    : new DOMException('The request was aborted', 'AbortError');

const toAbortError = (reason: unknown): Error =>
  reason instanceof Error ? reason : new DOMException(String(reason), 'AbortError');

class BridgeSocket extends EventEmitter {
  remoteAddress: string;

  remoteFamily: string;

  remotePort: number;

  encrypted: boolean;

  destroyed = false;

  writable = true;

  readable = true;

  destroyError?: Error;

  constructor(encrypted: boolean, socketInfo?: BridgeSocketInfo) {
    super();
    this.remoteAddress = socketInfo?.remoteAddress ?? '';
    this.remoteFamily = socketInfo?.remoteFamily ?? '';
    this.remotePort = socketInfo?.remotePort ?? 0;
    this.encrypted = socketInfo?.encrypted ?? encrypted;
  }

  destroy(error?: Error) {
    if (this.destroyed) {
      return this;
    }
    this.destroyed = true;
    this.writable = false;
    this.readable = false;
    this.destroyError = error;
    if (error && this.listenerCount('error') > 0) {
      this.emit('error', error);
    }
    this.emit('close', Boolean(error));
    return this;
  }

  setTimeout() {
    return this;
  }

  setNoDelay() {
    return this;
  }

  setKeepAlive() {
    return this;
  }
}

interface HeaderEntry {
  name: string;
  value: string | string[];
}

const normalizeHeaderValue = (value: OutgoingHttpHeader): string | string[] => {
  if (Array.isArray(value)) {
    return value.map((item) => String(item));
  }
  return String(value);
};

/**
 * Copies chunk bytes into a standalone Uint8Array so callers that mutate or reuse Node Buffers
 * after `res.write(chunk)` cannot corrupt queued stream data.
 */
const toCopiedUint8Array = (chunk: unknown, encoding: BufferEncoding): Uint8Array => {
  if (chunk instanceof Uint8Array) {
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    return copy;
  }
  if (typeof chunk === 'string') {
    const buf = Buffer.from(chunk, encoding);
    const copy = new Uint8Array(buf.byteLength);
    copy.set(buf);
    return copy;
  }
  const buf = Buffer.from(String(chunk));
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy;
};

class BridgeServerResponse extends Writable {
  /** Matches `node:http.ServerResponse` default (Koa's `createContext` overrides to `404`). */
  statusCode = 200;

  statusMessage = '';

  headersSent = false;

  finished = false;

  socket: BridgeSocket;

  req: IncomingMessage;

  private readonly requestMethod: string;

  private readonly headerStore = new Map<string, HeaderEntry>();

  private responseResolved = false;

  private readonly resolveResponse: (response: Response) => void;

  private readonly rejectResponse: (error: unknown) => void;

  private readonly onCleanup: () => void;

  private streamController: ReadableStreamDefaultController<Uint8Array> | null = null;

  private streamClosed = false;

  private hasBody = false;

  private pendingWriteCallback: ((error?: Error | null) => void) | null = null;

  private readonly onSocketClose = (): void => {
    const socketError = this.socket.destroyError;
    this.flushPendingWrite(socketError);

    if (this.streamController && !this.streamClosed) {
      this.streamClosed = true;
      if (socketError) {
        this.streamController.error(socketError);
      } else {
        this.streamController.close();
      }
    }

    if (!this.writableEnded && !this.destroyed) {
      this.destroy(socketError);
    }
  };

  constructor(
    req: IncomingMessage,
    socket: BridgeSocket,
    requestMethod: string,
    resolveResponse: (response: Response) => void,
    rejectResponse: (error: unknown) => void,
    onCleanup: () => void
  ) {
    super();
    this.req = req;
    this.socket = socket;
    this.requestMethod = requestMethod.toUpperCase();
    this.resolveResponse = resolveResponse;
    this.rejectResponse = rejectResponse;
    this.onCleanup = onCleanup;

    this.socket.once('close', this.onSocketClose);

    this.on('error', (error) => {
      this.cleanup();
      this.flushPendingWrite(error);
      if (!this.responseResolved) {
        this.responseResolved = true;
        this.rejectResponse(error);
      } else if (this.streamController && !this.streamClosed) {
        this.streamClosed = true;
        this.streamController.error(error);
      }
    });
  }

  private cleanup(): void {
    this.socket.off('close', this.onSocketClose);
    this.onCleanup();
  }

  private flushPendingWrite(error?: Error | null): void {
    const cb = this.pendingWriteCallback;
    if (cb) {
      this.pendingWriteCallback = null;
      cb(error);
    }
  }

  private abortRequest(error: Error): void {
    const req = this.req as IncomingMessage & { aborted?: boolean };
    if (!req.aborted) {
      req.aborted = true;
      req.emit('aborted');
    }
    if (!req.destroyed) {
      if (req.listenerCount('error') === 0) {
        req.on('error', () => {});
      }
      req.destroy(error);
    }
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
  }

  setHeader(name: string, value: OutgoingHttpHeader): this {
    if (this.headersSent) {
      return this;
    }
    const key = name.toLowerCase();
    this.headerStore.set(key, {
      name,
      value: normalizeHeaderValue(value),
    });
    return this;
  }

  appendHeader(name: string, value: OutgoingHttpHeader): this {
    if (this.headersSent) {
      return this;
    }
    const key = name.toLowerCase();
    const existing = this.headerStore.get(key);
    const nextValue = normalizeHeaderValue(value);

    if (!existing) {
      this.headerStore.set(key, { name, value: nextValue });
      return this;
    }

    const combined = [
      ...(Array.isArray(existing.value) ? existing.value : [existing.value]),
      ...(Array.isArray(nextValue) ? nextValue : [nextValue]),
    ];
    this.headerStore.set(key, { name: existing.name, value: combined });
    return this;
  }

  getHeader(name: string): string | string[] | undefined {
    return this.headerStore.get(name.toLowerCase())?.value;
  }

  getHeaderNames(): string[] {
    return Array.from(this.headerStore.keys());
  }

  getHeaders(): Record<string, string | string[]> {
    const headers: Record<string, string | string[]> = {};
    for (const [key, entry] of this.headerStore.entries()) {
      headers[key] = entry.value;
    }
    return headers;
  }

  hasHeader(name: string): boolean {
    return this.headerStore.has(name.toLowerCase());
  }

  removeHeader(name: string): void {
    if (this.headersSent) {
      return;
    }
    this.headerStore.delete(name.toLowerCase());
  }

  writeHead(
    statusCode: number,
    statusMessageOrHeaders?: string | Record<string, OutgoingHttpHeader> | OutgoingHttpHeader[],
    headersArg?: Record<string, OutgoingHttpHeader> | OutgoingHttpHeader[]
  ): this {
    if (this.headersSent) {
      return this;
    }

    this.statusCode = statusCode;

    let headersObj: Record<string, OutgoingHttpHeader> | OutgoingHttpHeader[] | undefined;
    if (typeof statusMessageOrHeaders === 'string') {
      this.statusMessage = statusMessageOrHeaders;
      headersObj = headersArg;
    } else {
      headersObj = statusMessageOrHeaders;
    }

    if (Array.isArray(headersObj)) {
      for (let i = 0; i < headersObj.length; i += 2) {
        const key = String(headersObj[i]);
        const val = headersObj[i + 1];
        if (val !== undefined) {
          this.appendHeader(key, val);
        }
      }
    } else if (headersObj) {
      for (const [key, val] of Object.entries(headersObj)) {
        if (val !== undefined) {
          this.setHeader(key, val);
        }
      }
    }

    this.headersSent = true;
    return this;
  }

  flushHeaders(): void {
    this.headersSent = true;
    if (!this.responseResolved) {
      this.commitResponse(!this.shouldOmitBody());
    }
  }

  private buildHeaders(): Headers {
    const headers = new Headers();
    for (const entry of this.headerStore.values()) {
      if (Array.isArray(entry.value)) {
        for (const item of entry.value) {
          headers.append(entry.name, item);
        }
      } else {
        headers.append(entry.name, entry.value);
      }
    }
    return headers;
  }

  private shouldOmitBody(): boolean {
    return this.requestMethod === 'HEAD' || NULL_BODY_STATUSES.has(this.statusCode);
  }

  private commitResponse(withStream: boolean): void {
    if (this.responseResolved) {
      return;
    }

    this.headersSent = true;
    this.responseResolved = true;
    const status = this.statusCode;

    // Fetch `Response` rejects status 101 (and anything outside 200..599) with a RangeError in Node/Undici.
    if (status === 101 || status < 200 || status > 599) {
      this.cleanup();
      this.flushPendingWrite();
      const error = new Error(
        status === 101
          ? 'HTTP 101 Switching Protocols is not supported over the Fetch bridge; use an HTTP upgrade handler instead.'
          : `Invalid HTTP response status code for Fetch Response: ${status}`
      );
      this.rejectResponse(error);
      return;
    }

    const headers = this.buildHeaders();

    if (!withStream || this.shouldOmitBody()) {
      try {
        this.resolveResponse(
          new Response(null, {
            status,
            statusText: this.statusMessage || undefined,
            headers,
          })
        );
      } catch (error) {
        this.cleanup();
        this.rejectResponse(error);
      }
      return;
    }

    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.streamController = controller;
      },
      pull: () => {
        this.flushPendingWrite();
      },
      cancel: (reason) => {
        this.streamClosed = true;
        this.flushPendingWrite();
        this.cleanup();
        const cancelError =
          reason instanceof Error
            ? reason
            : new DOMException('The response stream was cancelled', 'AbortError');
        this.abortRequest(cancelError);
        if (!this.destroyed) {
          this.destroy();
        }
      },
    });

    try {
      this.resolveResponse(
        new Response(body, {
          status,
          statusText: this.statusMessage || undefined,
          headers,
        })
      );
    } catch (error) {
      this.streamClosed = true;
      this.cleanup();
      this.rejectResponse(error);
    }
  }

  override _write(
    chunk: unknown,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    this.headersSent = true;

    if (!this.shouldOmitBody()) {
      const bytes = toCopiedUint8Array(chunk, encoding);

      if (bytes.byteLength > 0) {
        this.hasBody = true;
        if (!this.responseResolved) {
          this.commitResponse(true);
        }
        if (this.streamController && !this.streamClosed) {
          this.streamController.enqueue(bytes);
          if ((this.streamController.desiredSize ?? 1) <= 0) {
            this.pendingWriteCallback = callback;
            return;
          }
        }
      }
    }

    callback();
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.headersSent = true;
    this.finished = true;
    this.cleanup();
    this.flushPendingWrite();

    if (!this.responseResolved) {
      this.commitResponse(this.hasBody);
    }

    if (this.streamController && !this.streamClosed) {
      this.streamClosed = true;
      this.streamController.close();
    }

    callback();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.cleanup();
    this.flushPendingWrite(error);

    if (!this.responseResolved) {
      this.responseResolved = true;
      this.rejectResponse(error ?? new DOMException('The request was aborted', 'AbortError'));
    } else if (this.streamController && !this.streamClosed) {
      this.streamClosed = true;
      if (error) {
        this.streamController.error(error);
      } else {
        this.streamController.close();
      }
    }

    callback(error);
  }
}

const createBridgeRequest = (
  request: Request,
  socketInfo?: BridgeSocketInfo,
  pathnameOverride?: string,
  basePath?: string
): { req: IncomingMessage; socket: BridgeSocket } => {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const socket = new BridgeSocket(url.protocol === 'https:', socketInfo);

  const headers: IncomingHttpHeaders = {};
  const rawHeaders: string[] = [];

  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    rawHeaders.push(key, value);
    const existing = headers[lower];
    if (existing === undefined) {
      headers[lower] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      headers[lower] = [existing, value];
    }
  });

  if (!headers.host && url.host) {
    headers.host = url.host;
    rawHeaders.push('host', url.host);
  }

  const hasBody = method !== 'GET' && method !== 'HEAD' && Boolean(request.body);
  let readable: Readable;
  if (hasBody) {
    // Web Fetch Request objects created in-memory often omit both `content-length` and
    // `transfer-encoding`. Node parsers (`type-is` / `koa-body`) check for one of those
    // headers to detect whether a request carries a body stream.
    if (!headers['content-length'] && !headers['transfer-encoding']) {
      headers['transfer-encoding'] = 'chunked';
      rawHeaders.push('transfer-encoding', 'chunked');
    }
    readable = Readable.fromWeb(request.body as Parameters<typeof Readable.fromWeb>[0]);
  } else {
    readable = new Readable({
      read() {
        this.push(null);
      },
    });
  }

  const originalUrl = `${url.pathname}${url.search}`;
  const req = Object.assign(readable, {
    httpVersion: '1.1',
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    method,
    url: `${pathnameOverride ?? url.pathname}${url.search}`,
    __strapiOriginalUrl: originalUrl,
    __strapiBasePath: basePath ?? '',
    headers,
    rawHeaders,
    trailers: {},
    rawTrailers: [],
    aborted: false,
    complete: !hasBody,
    socket,
    connection: socket,
    setTimeout() {
      return this;
    },
  });

  if (hasBody) {
    readable.once('end', () => {
      req.complete = true;
    });
  }

  return {
    req: req as unknown as IncomingMessage,
    socket,
  };
};

export type KoaFetchBridgeHandler = (
  request: Request,
  socketInfo?: BridgeSocketInfo
) => Promise<Response>;

/**
 * Transitional Fetch -> Koa bridge.
 *
 * Converts an incoming Web Fetch `Request` into a Node-compatible `(req, res)` pair, executes
 * the legacy Koa application's callback in-process (zero TCP loopback), and returns a Web Fetch
 * `Response`.
 *
 * As `@strapi/core` migrates its internal middlewares, routing, auth, and controllers onto Hono,
 * routes move directly onto Hono and this bridge can be deleted once Koa is removed.
 */
export const createKoaFetchHandler = (
  koaApp: Koa,
  options?: KoaFetchHandlerOptions
): KoaFetchBridgeHandler => {
  const normalizedBasePath = normalizeBasePath(options?.basePath);
  const shouldStripBasePath = options?.stripBasePath ?? true;
  const getClientInfo = options?.getClientInfo;

  let callback: ((req: IncomingMessage, res: ServerResponse) => void) | undefined;

  return (request: Request, socketInfo?: BridgeSocketInfo): Promise<Response> => {
    // Short-circuit pre-aborted signals before invoking Koa so controllers never run.
    if (request.signal?.aborted) {
      return Promise.reject(getAbortReason(request.signal));
    }

    let pathnameOverride: string | undefined;
    if (normalizedBasePath) {
      const parsed = new URL(request.url);
      const { matched, strippedPathname } = stripBasePathFromPathname(
        parsed.pathname,
        normalizedBasePath,
        shouldStripBasePath
      );

      if (!matched) {
        return Promise.resolve(createBasePathNotFoundResponse());
      }

      pathnameOverride = strippedPathname;
    }

    if (!callback) {
      callback = koaApp.callback();
    }

    const clientInfo = getClientInfo?.(request);
    const effectiveSocketInfo: BridgeSocketInfo | undefined =
      socketInfo || clientInfo
        ? {
            remoteAddress: socketInfo?.remoteAddress ?? clientInfo?.remoteAddress,
            remoteFamily: socketInfo?.remoteFamily,
            remotePort: socketInfo?.remotePort,
            encrypted: socketInfo?.encrypted ?? clientInfo?.encrypted,
          }
        : undefined;

    const { req, socket } = createBridgeRequest(
      request,
      effectiveSocketInfo,
      pathnameOverride,
      normalizedBasePath
    );

    return new Promise<Response>((resolve, reject) => {
      let cleanup = () => {
        // No-op when no AbortSignal listener is attached
      };

      const res = new BridgeServerResponse(req, socket, request.method, resolve, reject, () =>
        cleanup()
      );

      if (request.signal) {
        const onAbort = () => {
          const abortError = toAbortError(getAbortReason(request.signal));
          (req as unknown as { aborted: boolean }).aborted = true;
          req.emit('aborted');
          if (!req.destroyed) {
            if (req.listenerCount('error') === 0) {
              req.on('error', () => {});
            }
            req.destroy(abortError);
          }
          if (!res.writableEnded && !res.destroyed) {
            res.destroy(abortError);
          }
          if (!socket.destroyed) {
            socket.destroy();
          }
        };

        request.signal.addEventListener('abort', onAbort, { once: true });
        cleanup = () => {
          request.signal.removeEventListener('abort', onAbort);
        };
      }

      try {
        callback!(req, res as unknown as ServerResponse);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  };
};
