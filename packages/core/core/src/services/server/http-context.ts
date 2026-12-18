import type { Modules } from '@strapi/types';

type HttpContext = Modules.Http.HttpContext;
type HttpCookies = Modules.Http.HttpCookies;
type CookieOptions = Modules.Http.CookieOptions;
type HttpResponseBuilder = Modules.Http.HttpResponseBuilder;
type HttpContextRaw = Modules.Http.HttpContextRaw;

export interface CreateHttpContextInput {
  request: Request;
  params?: Record<string, string>;
  ip?: string;
  secure?: boolean;
  state?: Record<string, unknown>;
  raw?: HttpContextRaw;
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

const serializeCookie = (name: string, value: string, options: CookieOptions = {}): string => {
  const parts = [`${name}=${encodeURIComponent(value)}`];

  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  }
  if (options.domain) {
    parts.push(`Domain=${options.domain}`);
  }
  if (options.path) {
    parts.push(`Path=${options.path}`);
  }
  if (options.expires) {
    parts.push(`Expires=${options.expires.toUTCString()}`);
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
        : options.sameSite.charAt(0).toUpperCase() + options.sameSite.slice(1);
    parts.push(`SameSite=${sameSite}`);
  }

  return parts.join('; ');
};

const parseQueryParams = (searchParams: URLSearchParams): Record<string, string | string[]> => {
  const query: Record<string, string | string[]> = {};

  searchParams.forEach((value, key) => {
    const existing = query[key];
    if (existing === undefined) {
      query[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      query[key] = [existing, value];
    }
  });

  return query;
};

const mergeHeaders = (base: Headers, extra?: Headers | Record<string, string>): Headers => {
  const merged = new Headers();

  base.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') {
      merged.append(key, value);
    } else {
      merged.set(key, value);
    }
  });

  if (extra) {
    new Headers(extra).forEach((value, key) => {
      if (key.toLowerCase() === 'set-cookie') {
        merged.append(key, value);
      } else {
        merged.set(key, value);
      }
    });
  }

  return merged;
};

const builtResponses = new WeakSet<Response>();

const markBuiltResponse = (res: Response): Response => {
  builtResponses.add(res);
  return res;
};

/**
 * Merges any headers / `Set-Cookie` values written to `ctx.response` or `ctx.cookies`
 * into a `Response` returned directly by a handler or middleware (not already built via `ctx.response`).
 */
export const applyContextHeadersToResponse = (ctx: HttpContext, res: Response): Response => {
  if (builtResponses.has(res)) {
    return res;
  }

  let hasContextHeaders = false;
  ctx.response.headers.forEach(() => {
    hasContextHeaders = true;
  });

  if (!hasContextHeaders) {
    return res;
  }

  const headers = mergeHeaders(ctx.response.headers, res.headers);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
};

/**
 * Creates a framework-agnostic Strapi `HttpContext` from a standard Web Fetch `Request`.
 * Zero Koa or Hono imports — every adapter (Hono, Koa, or future matchers) delegates here.
 */
export const createHttpContext = (input: CreateHttpContextInput): HttpContext => {
  const { request } = input;
  const url = new URL(request.url);
  const responseHeaders = new Headers();
  const parsedCookies = parseCookieHeader(request.headers.get('cookie'));

  const cookies: HttpCookies = {
    get(name) {
      return parsedCookies.get(name);
    },
    set(name, value, options) {
      parsedCookies.set(name, value);
      responseHeaders.append('set-cookie', serializeCookie(name, value, options));
    },
    delete(name, options = {}) {
      parsedCookies.delete(name);
      responseHeaders.append(
        'set-cookie',
        serializeCookie(name, '', {
          ...options,
          maxAge: 0,
          expires: new Date(0),
        })
      );
    },
  };

  const response: HttpResponseBuilder = {
    headers: responseHeaders,
    status: 200,
    get(name) {
      return responseHeaders.get(name);
    },
    set(name, value) {
      responseHeaders.set(name, value);
      return this;
    },
    append(name, value) {
      responseHeaders.append(name, value);
      return this;
    },
    json(data, status) {
      const headers = mergeHeaders(responseHeaders, {
        'content-type': 'application/json; charset=utf-8',
      });
      return markBuiltResponse(
        new Response(JSON.stringify(data), {
          status: status ?? this.status,
          headers,
        })
      );
    },
    text(body, status) {
      const headers = mergeHeaders(responseHeaders, {
        'content-type': 'text/plain; charset=utf-8',
      });
      return markBuiltResponse(
        new Response(body, {
          status: status ?? this.status,
          headers,
        })
      );
    },
    empty(status = 204) {
      return markBuiltResponse(
        new Response(null, {
          status,
          headers: mergeHeaders(responseHeaders),
        })
      );
    },
    redirect(location, status = 302) {
      const headers = mergeHeaders(responseHeaders, { location });
      return markBuiltResponse(new Response(null, { status, headers }));
    },
    send(data, status) {
      if (data === null || data === undefined) {
        return this.empty(status ?? 204);
      }
      if (typeof data === 'string') {
        return this.text(data, status);
      }
      return this.json(data, status);
    },
    created(data) {
      return this.send(data, 201);
    },
    deleted(data) {
      if (data == null) {
        return this.empty(204);
      }
      return this.send(data, 200);
    },
  };

  return {
    request,
    method: request.method.toUpperCase(),
    url,
    path: url.pathname,
    headers: request.headers,
    params: input.params ?? {},
    query: parseQueryParams(url.searchParams),
    ip: input.ip ?? '',
    secure: input.secure ?? url.protocol === 'https:',
    signal: request.signal,
    state: input.state ?? {},
    cookies,
    response,
    json<T = unknown>() {
      return request.json() as Promise<T>;
    },
    text() {
      return request.text();
    },
    formData() {
      return request.formData();
    },
    raw: input.raw,
  };
};
