/**
 * Framework-agnostic Strapi HTTP types (v6).
 *
 * Zero imports from `koa`, `@koa/router`, or `hono`: every handler, middleware, and route
 * definition targets Web Fetch (`Request` / `Response`) plus Strapi-owned primitives so the
 * underlying HTTP framework and router matcher remain swappable internal details.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'ALL';

export interface CookieOptions {
  domain?: string;
  expires?: Date;
  httpOnly?: boolean;
  maxAge?: number;
  path?: string;
  sameSite?: 'strict' | 'lax' | 'none' | boolean;
  secure?: boolean;
}

export interface HttpCookies {
  get(name: string): string | undefined;
  set(name: string, value: string, options?: CookieOptions): void;
  delete(name: string, options?: CookieOptions): void;
}

export interface HttpResponseBuilder {
  /** Mutable response headers merged into every Response produced via this builder. */
  headers: Headers;
  /** Default HTTP status used by `json()` / `text()` / `send()` when no explicit status is passed. */
  status: number;
  get(name: string): string | null;
  set(name: string, value: string): this;
  append(name: string, value: string): this;
  json(data: unknown, status?: number): Response;
  text(body: string, status?: number): Response;
  empty(status?: number): Response;
  redirect(url: string, status?: number): Response;
  send(data: unknown, status?: number): Response;
  created(data: unknown): Response;
  deleted(data?: unknown): Response;
}

export interface HttpContextRaw {
  /** @deprecated Transitional Node/framework escape hatch for SSE, MCP, and Data Transfer WS. */
  req?: unknown;
  /** @deprecated Transitional Node/framework escape hatch for SSE, MCP, and Data Transfer WS. */
  res?: unknown;
  /** @deprecated Transitional Koa context escape hatch during v6 migration. */
  koa?: unknown;
}

export interface HttpContext {
  /** Standard Web Fetch `Request`. */
  readonly request: Request;
  readonly method: string;
  readonly url: URL;
  readonly path: string;
  readonly headers: Headers;
  /** Route path parameters extracted by the active router matcher (e.g. `{ id: '42' }`). */
  readonly params: Record<string, string>;
  /** Parsed URL query parameters. */
  readonly query: Record<string, string | string[]>;
  /** Best-effort client IP address (from socket or trusted proxy headers). */
  readonly ip: string;
  /** Whether the request arrived over HTTPS / TLS. */
  readonly secure: boolean;
  /** Request cancellation signal (fires when the HTTP client disconnects). */
  readonly signal: AbortSignal;
  /** Per-request mutable state shared across middlewares, policies, and handlers. */
  readonly state: Record<string, unknown>;
  /** Framework-agnostic cookie reader/writer. */
  readonly cookies: HttpCookies;
  /** Framework-agnostic response builder. */
  readonly response: HttpResponseBuilder;

  json<T = unknown>(): Promise<T>;
  text(): Promise<string>;
  formData(): Promise<FormData>;

  /** @deprecated Transitional raw escape hatch for SSE, MCP, and Data Transfer WS. */
  readonly raw?: HttpContextRaw;
}

export type HttpNext = () => Promise<Response | void>;

export type HttpHandler = (ctx: HttpContext) => Response | Promise<Response | void> | void;

export type HttpMiddleware = (
  ctx: HttpContext,
  next: HttpNext
) => Response | Promise<Response | void> | void;

/**
 * Plain Strapi-owned route descriptor returned by `listRoutes()`.
 * Replaces `@koa/router`'s `Router.Layer` without leaking any router library types.
 */
export interface RouteDescriptor {
  method: HttpMethod;
  methods: HttpMethod[];
  path: string;
  prefix?: string;
  info?: Record<string, unknown>;
}

/**
 * Framework-agnostic Strapi HTTP route definition stored in Strapi's route registry
 * and compiled into whichever internal router matcher is active.
 */
export interface HttpRouteDefinition {
  method: HttpMethod;
  path: string;
  handler: HttpHandler;
  middlewares?: HttpMiddleware[];
  prefix?: string;
  info?: Record<string, unknown>;
}

export interface HttpMiddlewareRegistration {
  path?: string;
  middleware: HttpMiddleware;
}
