import { STATUS_CODES } from 'node:http';
import { Readable } from 'node:stream';
import createError from 'http-errors';
import * as qs from 'qs';
import type Koa from 'koa';
import type { Modules } from '@strapi/types';

import { formatHttpError } from '../errors';
import { errorMethodEntries } from './koa-methods';

type HttpContext = Modules.Http.HttpContext;
type HttpCookies = Modules.Http.HttpCookies;
type CookieOptions = Modules.Http.CookieOptions;
type HttpHeaders = Modules.Http.HttpHeaders;
type HttpMiddleware = Modules.Http.HttpMiddleware;
type HttpNext = Modules.Http.HttpNext;
type HttpRequest = Modules.Http.HttpRequest;
type HttpResponse = Modules.Http.HttpResponse;
type HttpContextState = Modules.Http.HttpContextState;
type FetchRouteHandler = Modules.Http.FetchRouteHandler;
type UploadedFile = Modules.Http.UploadedFile;

export const FETCH_HANDLER_SYMBOL = Symbol.for('strapi.http.fetchHandler');
const WRAPPED_MW_SYMBOL = Symbol.for('strapi.http.webResponseWrapped');

const BODY_LESS_STATUSES = new Set([204, 205, 304]);
const METHODS_WITHOUT_BODY = new Set(['GET', 'HEAD']);

// RFC 6265 section 4.1.1 cookie-name token (excludes CTLs, spaces, and separators)
const RFC6265_COOKIE_NAME_RE =
  /^[\u0021\u0023-\u0027\u002a\u002b\u002d\u002e\u0030-\u0039\u0041-\u005a\u005e-\u007a\u007c\u007e]+$/;
// Disallow CTL characters (0x00-0x1F, 0x7F) in cookie values and attribute values
// eslint-disable-next-line no-control-regex
const RFC6265_CTL_RE = /[\u0000-\u001f\u007f]/;

export interface MarkedFetchHandler {
  (ctx: HttpContext, next?: HttpNext): Promise<Response> | Response;
  [FETCH_HANDLER_SYMBOL]: FetchRouteHandler;
}

export const isFetchHandler = (fn: unknown): fn is MarkedFetchHandler => {
  return typeof fn === 'function' && FETCH_HANDLER_SYMBOL in fn;
};

/**
 * Wraps a Web Fetch `(request: Request, meta) => Response | Promise<Response>` handler
 * so it can be mounted directly as a Strapi route handler inside Strapi's unified
 * auth/policy/CORS/security middleware envelope.
 *
 * Routes using `fromFetchHandler()` automatically enable `config.rawBody = true` so
 * `strapi::body` does not consume the request body stream before the handler reads it.
 */
export const fromFetchHandler = (handler: FetchRouteHandler): HttpMiddleware => {
  const wrapped = (async (ctx: HttpContext) => {
    const request = ctx.toWebRequest();
    const strapiInstance =
      (ctx.state as Record<string, unknown>)?.__strapi ?? (global as any).strapi;
    return handler(request, {
      strapi: strapiInstance,
      state: ctx.state,
      params: ctx.params ?? {},
      ctx,
    });
  }) as unknown as MarkedFetchHandler;

  wrapped[FETCH_HANDLER_SYMBOL] = handler;
  return wrapped as unknown as HttpMiddleware;
};

/**
 * Applies a Web Standard `Response` onto a Strapi `HttpContext` (or Koa context):
 * - Copies all non-`set-cookie` headers via `ctx.set(...)`
 * - Appends every `response.headers.getSetCookie()` via `ctx.append('set-cookie', cookie)`
 * - Disables compression for `text/event-stream` SSE responses
 * - Streams `response.body` via `Readable.fromWeb()` without buffering (`arrayBuffer()` is never called)
 * - Cancels `response.body` and sets `ctx.body = null` for 204/205/304/HEAD
 * - Sets `ctx.status = response.status` AFTER `ctx.body` so Koa does not coerce 201/302 with null body to 204
 */
export const applyWebResponseToContext = async (
  ctx: HttpContext | Koa.Context,
  response: Response
): Promise<void> => {
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() !== 'set-cookie') {
      ctx.set(key, value);
    }
  });

  const setCookies =
    typeof (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie ===
    'function'
      ? (response.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
      : [];

  for (const cookie of setCookies) {
    ctx.append('set-cookie', cookie);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.toLowerCase().includes('text/event-stream')) {
    (ctx as any).compress = false;
  }

  const isHead = (ctx.method || '').toUpperCase() === 'HEAD';
  if (BODY_LESS_STATUSES.has(response.status) || isHead) {
    if (response.body) {
      await response.body.cancel().catch(() => undefined);
    }
    const contentLength = response.headers.get('content-length');
    ctx.body = null;
    if (isHead && contentLength !== null) {
      ctx.set('content-length', contentLength);
    }
    ctx.status = response.status;
    return;
  }

  if (response.body) {
    ctx.body = Readable.fromWeb(response.body as any);
  } else {
    ctx.body = null;
  }

  // Set status AFTER body so Koa does not coerce 201/302 with null body to 204
  ctx.status = response.status;
};

/**
 * Wraps any middleware or controller handler so returning a Web Standard `Response`
 * is bridged onto `ctx` immediately upon resolution — before post-`next()` outer
 * onion middlewares run.
 */
export const wrapMiddlewareForWebResponse = <T extends (...args: any[]) => any>(fn: T): T => {
  if ((fn as any)[WRAPPED_MW_SYMBOL]) {
    return fn;
  }

  const wrapped = async function wrappedWebResponseMiddleware(
    this: unknown,
    ctx: HttpContext,
    next: HttpNext
  ) {
    const result = await fn.call(this, ctx, next);
    if (result instanceof Response) {
      await applyWebResponseToContext(ctx, result);
      return;
    }
    return result;
  };

  (wrapped as any)[WRAPPED_MW_SYMBOL] = true;
  return wrapped as unknown as T;
};

const hasBodyHeaders = (headers: HttpHeaders): boolean => {
  if (headers['transfer-encoding']) {
    return true;
  }
  const contentLength = headers['content-length'];
  if (typeof contentLength === 'string') {
    const parsed = Number(contentLength);
    return Number.isFinite(parsed) && parsed > 0;
  }
  return false;
};

const createBodyConsumedError = () =>
  new Error(
    'Cannot call ctx.toWebRequest(): the request body stream has already been consumed by strapi::body. Set `config: { rawBody: true }` on this route to access the raw Web Fetch Request.'
  );

/**
 * Attaches Strapi v6 `HttpContext` helpers onto a Koa context once per request:
 * - `ctx.basePath` (default `''`)
 * - `ctx.signal` (`AbortSignal` wired to `req`/`res` abort/close with guaranteed listener cleanup)
 * - lazy memoized `ctx.toWebRequest()`
 * - `ctx.raw` (`{ koa, req, res }`)
 *
 * Returns a cleanup callback to be invoked in a `finally` block (or deferred until stream
 * completion for live `Readable` responses such as SSE).
 */
export const attachHttpContextToKoa = (koaCtx: Koa.Context): (() => void) => {
  const ctx = koaCtx as unknown as HttpContext & Koa.Context;
  const rawReq = koaCtx.req as
    (typeof koaCtx.req & { __strapiBasePath?: string; __strapiOriginalUrl?: string }) | undefined;

  if (rawReq?.__strapiBasePath !== undefined) {
    ctx.basePath = rawReq.__strapiBasePath;
  } else if (ctx.basePath === undefined) {
    ctx.basePath = '';
  }

  if (rawReq?.__strapiOriginalUrl !== undefined) {
    koaCtx.originalUrl = rawReq.__strapiOriginalUrl;
    if (koaCtx.request) {
      koaCtx.request.originalUrl = rawReq.__strapiOriginalUrl;
    }
  }

  if (ctx.params === undefined) {
    ctx.params = {};
  }

  ctx.raw = {
    koa: koaCtx,
    req: koaCtx.req,
    res: koaCtx.res,
  };

  const abortController = new AbortController();
  let cleanedUp = false;

  const cleanupListeners = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    koaCtx.req?.off?.('aborted', onAbort);
    koaCtx.res?.off?.('close', onAbort);
    koaCtx.res?.off?.('finish', cleanupListeners);
  };

  const onAbort = () => {
    if (!koaCtx.res?.writableEnded) {
      abortController.abort();
    }
    cleanupListeners();
  };

  koaCtx.req?.once?.('aborted', onAbort);
  koaCtx.res?.once?.('close', onAbort);
  ctx.signal = abortController.signal;

  let cachedWebRequest: Request | undefined;

  ctx.toWebRequest = () => {
    if (cachedWebRequest) {
      return cachedWebRequest;
    }

    const method = (koaCtx.method || 'GET').toUpperCase();
    const isBodyBearingMethod = !METHODS_WITHOUT_BODY.has(method);

    if (
      isBodyBearingMethod &&
      (koaCtx.state?.__bodyConsumed === true ||
        (koaCtx.req?.readableEnded === true && hasBodyHeaders(koaCtx.headers)))
    ) {
      throw createBodyConsumedError();
    }

    const protocol = koaCtx.secure ? 'https' : 'http';
    const host = koaCtx.headers.host || 'localhost';
    const url = `${protocol}://${host}${koaCtx.originalUrl || koaCtx.url || '/'}`;

    const headers = new Headers();
    for (const [key, value] of Object.entries(koaCtx.headers)) {
      if (value === undefined || key.startsWith(':')) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(key, item);
        }
      } else {
        headers.append(key, value);
      }
    }

    const init: RequestInit & { duplex?: 'half' } = {
      method,
      headers,
      signal: abortController.signal,
    };

    if (isBodyBearingMethod && koaCtx.req && !koaCtx.req.readableEnded) {
      init.body = Readable.toWeb(koaCtx.req) as unknown as RequestInit['body'];
      init.duplex = 'half';
    }

    cachedWebRequest = new Request(url, init);
    return cachedWebRequest;
  };

  return () => {
    // If the response body is a live Readable stream (e.g. SSE), keep abort wiring active
    // until the response finishes or closes, then guarantee listener removal.
    if (koaCtx.body instanceof Readable && !koaCtx.res?.writableEnded) {
      koaCtx.res?.once?.('finish', cleanupListeners);
      return;
    }
    cleanupListeners();
  };
};

// ---------------------------------------------------------------------------
// Standalone Koa-free HttpContext (for conformance tests & engine-agnostic execution)
// ---------------------------------------------------------------------------

export interface CreateStandaloneHttpContextInput {
  request: Request;
  params?: Record<string, string>;
  ip?: string;
  secure?: boolean;
  basePath?: string;
  state?: HttpContextState;
  qsOptions?: qs.IParseOptions;
  body?: unknown;
  files?: Record<string, UploadedFile | UploadedFile[]>;
}

const parseCookieHeader = (header: string | null): Map<string, string> => {
  const cookies = new Map<string, string>();
  if (!header) {
    return cookies;
  }

  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!name) {
      continue;
    }
    try {
      cookies.set(name, decodeURIComponent(rawValue));
    } catch {
      cookies.set(name, rawValue);
    }
  }

  return cookies;
};

const validateCookieName = (name: string): void => {
  if (!name || !RFC6265_COOKIE_NAME_RE.test(name)) {
    throw new TypeError(`Invalid cookie name "${name}" (RFC 6265).`);
  }
};

const validateCookieAttrValue = (attrName: string, value: string): void => {
  if (RFC6265_CTL_RE.test(value) || value.includes(';')) {
    throw new TypeError(`Invalid cookie ${attrName} "${value}" (RFC 6265).`);
  }
};

const serializeCookie = (
  name: string,
  value: string | null | undefined,
  options: CookieOptions = {}
): string => {
  validateCookieName(name);

  const isDelete = value === null || value === undefined;
  const stringValue = isDelete ? '' : String(value);

  if (RFC6265_CTL_RE.test(stringValue)) {
    throw new TypeError(`Invalid cookie value for "${name}" (RFC 6265).`);
  }

  const parts = [`${name}=${encodeURIComponent(stringValue)}`];

  if (isDelete) {
    parts.push('Max-Age=0');
    parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  } else {
    // v5-compatible millisecond maxAge
    if (options.maxAge !== undefined) {
      const seconds = Math.max(0, Math.floor(options.maxAge / 1000));
      parts.push(`Max-Age=${seconds}`);
      if (options.maxAge <= 0) {
        parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
      }
    }
    if (options.expires) {
      parts.push(`Expires=${options.expires.toUTCString()}`);
    }
  }

  if (options.domain) {
    validateCookieAttrValue('domain', options.domain);
    parts.push(`Domain=${options.domain}`);
  }

  const cookiePath = options.path ?? '/';
  if (cookiePath) {
    validateCookieAttrValue('path', cookiePath);
    parts.push(`Path=${cookiePath}`);
  }

  if (options.httpOnly) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }
  if (options.sameSite !== undefined && options.sameSite !== false) {
    const sameSite =
      options.sameSite === true
        ? 'Strict'
        : options.sameSite.charAt(0).toUpperCase() + options.sameSite.slice(1).toLowerCase();
    parts.push(`SameSite=${sameSite}`);
  }
  if (options.partitioned) {
    parts.push('Partitioned');
  }

  return parts.join('; ');
};

const extractRequestHeaders = (headers: Headers): HttpHeaders => {
  const result: HttpHeaders = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    const existing = result[lower];
    if (existing === undefined) {
      result[lower] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      result[lower] = [existing, value];
    }
  });
  return result;
};

/**
 * Creates a standalone, Koa-free Strapi `HttpContext` from a Web Fetch `Request`.
 * Supports v5-aligned mutable `status`/`body`/`headers`, `qs`-parsed `query`,
 * RFC 6265 cookies with millisecond `maxAge`, all Strapi error helpers, and `toWebRequest()`.
 */
export const createStandaloneHttpContext = (
  input: CreateStandaloneHttpContextInput
): HttpContext => {
  const { request } = input;
  const parsedUrl = new URL(request.url);
  const method = request.method.toUpperCase();
  const querystring = parsedUrl.search.startsWith('?') ? parsedUrl.search.slice(1) : '';
  const url = `${parsedUrl.pathname}${parsedUrl.search}`;
  const reqHeaders = extractRequestHeaders(request.headers);
  const query = qs.parse(querystring, input.qsOptions) as Record<string, any>;
  const secure = input.secure ?? parsedUrl.protocol === 'https:';
  const ip = input.ip ?? '';

  const resHeaders: HttpHeaders = {};
  const setCookieValues: string[] = [];
  const parsedCookies = parseCookieHeader(request.headers.get('cookie'));

  let status = 404;
  let explicitStatus = false;
  let message = STATUS_CODES[404] ?? 'Not Found';
  let body: unknown;

  const setHeader = (
    field: string | Record<string, string | string[]>,
    value?: string | string[]
  ) => {
    if (typeof field === 'object' && field !== null) {
      for (const [k, v] of Object.entries(field)) {
        setHeader(k, v);
      }
      return;
    }

    const lower = field.toLowerCase();
    if (lower === 'set-cookie') {
      setCookieValues.length = 0;
      if (Array.isArray(value)) {
        setCookieValues.push(...value);
      } else if (value !== undefined) {
        setCookieValues.push(String(value));
      }
      resHeaders['set-cookie'] = [...setCookieValues];
      return;
    }

    if (value !== undefined) {
      resHeaders[lower] = Array.isArray(value) ? [...value] : String(value);
    }
  };

  const appendHeader = (field: string, value: string | string[]) => {
    const lower = field.toLowerCase();
    const additions = Array.isArray(value) ? value.map(String) : [String(value)];

    if (lower === 'set-cookie') {
      setCookieValues.push(...additions);
      resHeaders['set-cookie'] = [...setCookieValues];
      return;
    }

    const existing = resHeaders[lower];
    if (existing === undefined) {
      resHeaders[lower] = additions.length === 1 ? additions[0] : additions;
    } else if (Array.isArray(existing)) {
      resHeaders[lower] = [...existing, ...additions];
    } else {
      resHeaders[lower] = [existing, ...additions];
    }
  };

  const getResponseHeader = (field: string): string => {
    const val = resHeaders[field.toLowerCase()];
    if (val === undefined) {
      return '';
    }
    return Array.isArray(val) ? val.join(', ') : val;
  };

  const removeHeader = (field: string) => {
    const lower = field.toLowerCase();
    if (lower === 'set-cookie') {
      setCookieValues.length = 0;
    }
    delete resHeaders[lower];
  };

  const setStatus = (code: number) => {
    status = code;
    explicitStatus = true;
    message = STATUS_CODES[code] ?? '';
  };

  const setBody = (val: unknown) => {
    body = val;
    if (val == null) {
      if (!explicitStatus) {
        status = 204;
        message = STATUS_CODES[204] ?? 'No Content';
      }
      removeHeader('content-type');
      removeHeader('content-length');
      return;
    }

    if (!explicitStatus) {
      status = 200;
      message = STATUS_CODES[200] ?? 'OK';
    }

    if (!getResponseHeader('content-type')) {
      if (typeof val === 'string') {
        const trimmed = val.trimStart();
        setHeader(
          'content-type',
          trimmed.startsWith('<') ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8'
        );
      } else if (
        !(val instanceof Uint8Array) &&
        !(val instanceof Readable) &&
        !(typeof ReadableStream !== 'undefined' && val instanceof ReadableStream)
      ) {
        setHeader('content-type', 'application/json; charset=utf-8');
      }
    }
  };

  const cookies: HttpCookies = {
    get(name) {
      return parsedCookies.get(name);
    },
    set(name, value, options) {
      const serialized = serializeCookie(name, value, options);
      if (value === null || value === undefined) {
        parsedCookies.delete(name);
      } else {
        parsedCookies.set(name, value);
      }
      appendHeader('set-cookie', serialized);
      return cookies;
    },
  };

  const httpRequest: HttpRequest = {
    method,
    url,
    originalUrl: url,
    path: parsedUrl.pathname,
    querystring,
    headers: reqHeaders,
    header: reqHeaders,
    ip,
    secure,
    protocol: parsedUrl.protocol.replace(/:$/, ''),
    host: parsedUrl.host,
    hostname: parsedUrl.hostname,
    query,
    body: input.body,
    files: input.files,
  };

  const httpResponse: HttpResponse = {
    get status() {
      return status;
    },
    set status(code: number) {
      setStatus(code);
    },
    get _explicitStatus() {
      return explicitStatus;
    },
    get message() {
      return message;
    },
    set message(val: string) {
      message = val;
    },
    get body() {
      return body;
    },
    set body(val: unknown) {
      setBody(val);
    },
    headers: resHeaders,
    get type() {
      return getResponseHeader('content-type').split(';')[0].trim();
    },
    set type(val: string) {
      if (!val) {
        removeHeader('content-type');
      } else if (val === 'json') {
        setHeader('content-type', 'application/json; charset=utf-8');
      } else if (val === 'html') {
        setHeader('content-type', 'text/html; charset=utf-8');
      } else if (val === 'text') {
        setHeader('content-type', 'text/plain; charset=utf-8');
      } else {
        setHeader('content-type', val);
      }
    },
    get: getResponseHeader,
    set: setHeader,
    append: appendHeader,
    remove: removeHeader,
  };

  const state: HttpContextState = input.state ?? {};

  const ctx: Record<string, any> = {
    request: httpRequest,
    response: httpResponse,
    params: input.params ?? {},
    query,
    state,
    session: undefined,
    basePath: input.basePath ?? '',
    signal: request.signal,
    method,
    url,
    parsedUrl,
    originalUrl: url,
    path: parsedUrl.pathname,
    querystring,
    headers: reqHeaders,
    header: reqHeaders,
    ip,
    secure,
    cookies,
    get status() {
      return status;
    },
    set status(code: number) {
      setStatus(code);
    },
    get message() {
      return message;
    },
    set message(val: string) {
      message = val;
    },
    get body() {
      return body;
    },
    set body(val: unknown) {
      setBody(val);
    },
    get type() {
      return httpResponse.type;
    },
    set type(val: string) {
      httpResponse.type = val;
    },
    get(field: string): string {
      const val = reqHeaders[field.toLowerCase()];
      if (val === undefined) {
        return '';
      }
      return Array.isArray(val) ? val.join(', ') : val;
    },
    set: setHeader,
    append: appendHeader,
    remove: removeHeader,
    vary(field: string) {
      const current = getResponseHeader('vary');
      const existing = current
        ? current
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
        : [];
      if (!existing.some((v) => v.toLowerCase() === field.toLowerCase())) {
        existing.push(field);
        setHeader('vary', existing.join(', '));
      }
    },
    attachment(filename?: string, options?: { type?: string }) {
      const dispositionType = options?.type ?? 'attachment';
      const headerValue = filename
        ? `${dispositionType}; filename="${filename.replace(/"/g, '\\"')}"`
        : dispositionType;
      setHeader('content-disposition', headerValue);
    },
    redirect(location: string) {
      setHeader('location', location);
      if (status < 300 || status >= 400) {
        setStatus(302);
      }
      body = null;
    },
    send(data?: unknown, statusCode = 200) {
      setStatus(statusCode);
      setBody(data);
    },
    created(data?: unknown) {
      setStatus(201);
      setBody(data);
    },
    deleted(data?: unknown) {
      if (data == null) {
        setStatus(204);
      } else {
        setStatus(200);
        setBody(data);
      }
    },
    throw(
      statusCode: number,
      errMessage?: string | Error | Record<string, unknown>,
      properties?: Record<string, unknown>
    ): never {
      const args: unknown[] = [statusCode];
      if (errMessage !== undefined) {
        args.push(errMessage);
      }
      if (properties !== undefined) {
        args.push(properties);
      }
      throw (createError as (...a: unknown[]) => Error)(...args);
    },
    toWebRequest(): Request {
      if (!METHODS_WITHOUT_BODY.has(method) && state.__bodyConsumed === true) {
        throw createBodyConsumedError();
      }
      return request;
    },
  };

  // Register every 4xx/5xx Strapi error helper
  for (const { code, statusName, methodName } of errorMethodEntries()) {
    ctx[methodName] = (
      response: string | object = statusName,
      details: Record<string, unknown> = {}
    ) => {
      const httpError = createError(code, response, { details });
      const formatted = formatHttpError(httpError);
      setStatus(formatted.status);
      setBody(formatted.body);
    };
  }
  ctx.entityTooLarge = ctx.payloadTooLarge;

  return ctx as unknown as HttpContext;
};

/**
 * Materializes a standalone (Koa-free) `HttpContext` into a Web Standard `Response`.
 * Streams `Readable` / `ReadableStream` bodies without buffering and preserves multi-value `Set-Cookie`.
 */
export const standaloneContextToWebResponse = (ctx: HttpContext): Response => {
  const headers = new Headers();

  for (const [key, value] of Object.entries(ctx.response.headers)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, value);
    }
  }

  const isHead = ctx.method.toUpperCase() === 'HEAD';
  const status = ctx.status;

  if (BODY_LESS_STATUSES.has(status) || isHead || ctx.body == null) {
    if (ctx.body instanceof Readable && !ctx.body.destroyed) {
      ctx.body.destroy();
    } else if (typeof ReadableStream !== 'undefined' && ctx.body instanceof ReadableStream) {
      ctx.body.cancel().catch(() => undefined);
    }
    return new Response(null, { status, headers });
  }

  type ResponseBodyInit = ConstructorParameters<typeof Response>[0];
  let responseBody: ResponseBodyInit;
  if (typeof ctx.body === 'string' || ctx.body instanceof Uint8Array) {
    responseBody = ctx.body as ResponseBodyInit;
  } else if (typeof ReadableStream !== 'undefined' && ctx.body instanceof ReadableStream) {
    responseBody = ctx.body;
  } else if (ctx.body instanceof Readable) {
    responseBody = Readable.toWeb(ctx.body) as unknown as ResponseBodyInit;
  } else {
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json; charset=utf-8');
    }
    responseBody = JSON.stringify(ctx.body);
  }

  return new Response(responseBody, { status, headers });
};
