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

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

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

export const normalizeBasePath = (basePath?: string): string => {
  if (!basePath || basePath === '/') {
    return '';
  }
  const withLeading = basePath.startsWith('/') ? basePath : `/${basePath}`;
  return withLeading.replace(/\/+$/, '');
};

/**
 * Strips a mount `basePath` prefix (e.g. `'/cms'`) from a Web Fetch `Request` URL while
 * preserving query string, method, headers, body stream, and `AbortSignal`.
 *
 * If the incoming pathname does not start with `basePath` (for example when a host framework
 * such as Express already stripped its mount prefix), the request is returned unchanged.
 */
export const rewriteRequestBasePath = (request: Request, basePath: string): Request => {
  if (!basePath) {
    return request;
  }

  const parsed = new URL(request.url);
  if (parsed.pathname === basePath) {
    parsed.pathname = '/';
  } else if (parsed.pathname.startsWith(`${basePath}/`)) {
    parsed.pathname = parsed.pathname.slice(basePath.length);
  } else {
    return request;
  }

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

class BridgeSocket extends EventEmitter {
  remoteAddress: string;

  remoteFamily: string;

  remotePort: number;

  encrypted: boolean;

  destroyed = false;

  writable = true;

  readable = true;

  constructor(encrypted: boolean, socketInfo?: BridgeSocketInfo) {
    super();
    this.remoteAddress = socketInfo?.remoteAddress ?? '127.0.0.1';
    this.remoteFamily = socketInfo?.remoteFamily ?? 'IPv4';
    this.remotePort = socketInfo?.remotePort ?? 0;
    this.encrypted = socketInfo?.encrypted ?? encrypted;
  }

  destroy() {
    this.destroyed = true;
    this.writable = false;
    this.readable = false;
    this.emit('close');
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

    this.on('error', (error) => {
      this.onCleanup();
      if (!this.responseResolved) {
        this.responseResolved = true;
        this.rejectResponse(error);
      } else if (this.streamController && !this.streamClosed) {
        this.streamClosed = true;
        this.streamController.error(error);
      }
    });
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
    const headers = this.buildHeaders();
    const status = this.statusCode;

    if (!withStream || this.shouldOmitBody()) {
      this.resolveResponse(
        new Response(null, {
          status,
          statusText: this.statusMessage || undefined,
          headers,
        })
      );
      return;
    }

    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.streamController = controller;
      },
      cancel: () => {
        this.streamClosed = true;
        this.onCleanup();
        this.destroy();
      },
    });

    this.resolveResponse(
      new Response(body, {
        status,
        statusText: this.statusMessage || undefined,
        headers,
      })
    );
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
        }
      }
    }

    callback();
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.headersSent = true;
    this.finished = true;
    this.onCleanup();

    if (!this.responseResolved) {
      this.commitResponse(this.hasBody);
    }

    if (this.streamController && !this.streamClosed) {
      this.streamClosed = true;
      this.streamController.close();
    }

    callback();
    queueMicrotask(() => {
      this.emit('close');
    });
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.onCleanup();

    if (!this.responseResolved) {
      this.responseResolved = true;
      if (error) {
        this.rejectResponse(error);
      } else {
        this.resolveResponse(new Response(null, { status: this.statusCode }));
      }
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
  socketInfo?: BridgeSocketInfo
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

  let readable: Readable;
  if (method !== 'GET' && method !== 'HEAD' && request.body) {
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

  const req = Object.assign(readable, {
    httpVersion: '1.1',
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    method,
    url: `${url.pathname}${url.search}`,
    headers,
    rawHeaders,
    trailers: {},
    rawTrailers: [],
    aborted: false,
    complete: method === 'GET' || method === 'HEAD' || !request.body,
    socket,
    connection: socket,
    setTimeout() {
      return this;
    },
  });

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
export const createKoaFetchHandler = (koaApp: Koa): KoaFetchBridgeHandler => {
  let callback: ((req: IncomingMessage, res: ServerResponse) => void) | undefined;

  return (request: Request, socketInfo?: BridgeSocketInfo): Promise<Response> => {
    if (!callback) {
      callback = koaApp.callback();
    }

    const { req, socket } = createBridgeRequest(request, socketInfo);

    return new Promise<Response>((resolve, reject) => {
      let cleanup = () => {
        // No-op when no AbortSignal listener is attached
      };

      const res = new BridgeServerResponse(req, socket, request.method, resolve, reject, () =>
        cleanup()
      );

      if (request.signal) {
        const onAbort = () => {
          (req as unknown as { aborted: boolean }).aborted = true;
          req.emit('aborted');
          req.emit('close');
          if (!socket.destroyed) {
            socket.destroy();
          }
          if (!res.writableEnded && !res.destroyed) {
            res.destroy();
          }
        };

        if (request.signal.aborted) {
          onAbort();
        } else {
          request.signal.addEventListener('abort', onAbort, { once: true });
          cleanup = () => {
            request.signal.removeEventListener('abort', onAbort);
          };
        }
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
