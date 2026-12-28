/**
 * Framework-agnostic Strapi HTTP types (v6).
 *
 * Zero imports from `koa`, `@koa/router`, `hono`, or `node:http`: every handler, middleware,
 * policy, and route definition targets Strapi-owned HTTP contracts plus standard Web Fetch
 * (`Request` / `Response`) opt-ins so the underlying HTTP engine remains a swappable internal
 * detail.
 */

import type * as Core from '../core';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'ALL';

export type HttpHeaders = Record<string, string | string[] | undefined>;

export interface UploadedFile {
  filepath: string;
  originalFilename?: string | null;
  newFilename?: string;
  mimetype?: string | null;
  size: number;
  hash?: string | null;
  [key: string]: unknown;
}

export interface HttpRequest {
  method: string;
  url: string;
  originalUrl: string;
  path: string;
  querystring: string;
  headers: HttpHeaders;
  header: HttpHeaders;
  ip: string;
  secure: boolean;
  protocol: string;
  host: string;
  hostname: string;
  query: Record<string, any>;
  body: any;
  rawBody?: string | Uint8Array;
  files?: Record<string, UploadedFile | UploadedFile[]>;
  [key: string]: any;
}

export interface CookieOptions {
  /**
   * Cookie lifetime in milliseconds (preserved from v5 for compatibility with
   * `session-auth` and plugins).
   */
  maxAge?: number;
  signed?: boolean;
  expires?: Date;
  path?: string;
  domain?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'strict' | 'lax' | 'none' | boolean;
  overwrite?: boolean;
  partitioned?: boolean;
}

export interface HttpCookies {
  get(name: string, options?: { signed?: boolean }): string | undefined;
  set(name: string, value?: string | null, options?: CookieOptions): HttpCookies;
}

export interface HttpContextState {
  auth?: any;
  user?: any;
  userAbility?: any;
  route?: any;
  /** Admin session-manager state (separate from top-level `ctx.session` used by `strapi::session`). */
  session?: any;
  matchedRoute?: string;
  isAuthenticated?: boolean;
  [key: string]: any;
}

export type HttpErrorHelper = (message?: string | object, details?: Record<string, unknown>) => any;

export interface HttpResponseErrorMethods {
  badRequest: HttpErrorHelper;
  unauthorized: HttpErrorHelper;
  paymentRequired: HttpErrorHelper;
  forbidden: HttpErrorHelper;
  notFound: HttpErrorHelper;
  methodNotAllowed: HttpErrorHelper;
  notAcceptable: HttpErrorHelper;
  proxyAuthenticationRequired: HttpErrorHelper;
  requestTimeout: HttpErrorHelper;
  conflict: HttpErrorHelper;
  gone: HttpErrorHelper;
  lengthRequired: HttpErrorHelper;
  preconditionFailed: HttpErrorHelper;
  payloadTooLarge: HttpErrorHelper;
  entityTooLarge: HttpErrorHelper;
  uriTooLong: HttpErrorHelper;
  unsupportedMediaType: HttpErrorHelper;
  rangeNotSatisfiable: HttpErrorHelper;
  expectationFailed: HttpErrorHelper;
  imATeapot: HttpErrorHelper;
  misdirectedRequest: HttpErrorHelper;
  unprocessableEntity: HttpErrorHelper;
  locked: HttpErrorHelper;
  failedDependency: HttpErrorHelper;
  tooEarly: HttpErrorHelper;
  upgradeRequired: HttpErrorHelper;
  preconditionRequired: HttpErrorHelper;
  tooManyRequests: HttpErrorHelper;
  requestHeaderFieldsTooLarge: HttpErrorHelper;
  unavailableForLegalReasons: HttpErrorHelper;
  internalServerError: HttpErrorHelper;
  notImplemented: HttpErrorHelper;
  badGateway: HttpErrorHelper;
  serviceUnavailable: HttpErrorHelper;
  gatewayTimeout: HttpErrorHelper;
  httpVersionNotSupported: HttpErrorHelper;
  variantAlsoNegotiates: HttpErrorHelper;
  insufficientStorage: HttpErrorHelper;
  loopDetected: HttpErrorHelper;
  bandwidthLimitExceeded: HttpErrorHelper;
  notExtended: HttpErrorHelper;
  networkAuthenticationRequired: HttpErrorHelper;
}

export interface HttpResponse {
  status: number;
  message: string;
  body: unknown;
  headers: HttpHeaders;
  type: string;
  get(field: string): string;
  set(field: string | Record<string, string | string[]>, value?: string | string[]): void;
  append(field: string, value: string | string[]): void;
  remove(field: string): void;
  [key: string]: any;
}

export interface HttpContextRaw {
  /** @deprecated Legacy escape hatch */
  koa?: unknown;
  /** @deprecated Legacy escape hatch */
  req?: unknown;
  /** @deprecated Legacy escape hatch */
  res?: unknown;
}

export interface HttpContext<
  TParams = Record<string, string>,
  // TODO(v6): tighten TQuery and TBody defaults to `unknown` once the Zod migration and strict types (#28147) land.
  TQuery = Record<string, any>,
  TBody = any,
  TState extends HttpContextState = HttpContextState,
> extends HttpResponseErrorMethods {
  request: HttpRequest & { body: TBody; query: TQuery };
  response: HttpResponse;
  params: TParams;
  query: TQuery;
  state: TState;
  /** Top-level `strapi::session` object (separate from Admin session-manager's `ctx.state.session`). */
  session?: Record<string, any> | null;
  basePath: string;
  signal: AbortSignal;
  method: string;
  url: string;
  parsedUrl?: URL;
  originalUrl: string;
  path: string;
  querystring: string;
  headers: HttpHeaders;
  header: HttpHeaders;
  ip: string;
  secure: boolean;
  status: number;
  message: string;
  body: unknown;
  type: string;
  cookies: HttpCookies;
  get(field: string): string;
  set(field: string | Record<string, string | string[]>, value?: string | string[]): void;
  append(field: string, value: string | string[]): void;
  remove(field: string): void;
  vary(field: string): void;
  attachment(filename?: string, options?: { type?: string }): void;
  redirect(url: string, alt?: string): void;
  send(body?: unknown, status?: number): any;
  created(body?: unknown): any;
  deleted(body?: unknown): any;
  throw(
    status: number,
    message?: string | Error | Record<string, unknown>,
    properties?: Record<string, unknown>
  ): never;
  toWebRequest(): Request;
  /** @deprecated Legacy escape hatch */
  raw?: HttpContextRaw;
}

export type HttpNext = () => Promise<any>;

export type HttpHandler = (ctx: HttpContext, next?: HttpNext) => Promise<unknown> | unknown;

export type HttpMiddleware = (ctx: HttpContext, next: HttpNext) => Promise<unknown> | unknown;

export interface FetchHandlerMeta {
  strapi: any;
  state: HttpContextState;
  params: Record<string, string>;
  ctx: HttpContext;
}

export type FetchRouteHandler = (
  request: Request,
  meta: FetchHandlerMeta
) => Promise<Response> | Response;

/**
 * Plain Strapi-owned route descriptor returned by `listRoutes()`.
 */
export interface RouteDescriptor {
  method: HttpMethod;
  methods?: HttpMethod[];
  path: string;
  prefix?: string;
  info?: Record<string, unknown>;
}

export interface MatchedRoute {
  route: any;
  params: Record<string, string>;
  path: string;
}

export interface FetchClientInfo {
  remoteAddress?: string;
  encrypted?: boolean;
}

export interface FetchHandlerOptions {
  basePath?: string;
  stripBasePath?: boolean;
  getClientInfo?: (request: Request) => FetchClientInfo | undefined;
}

export type FetchHandler = (request: Request) => Promise<Response>;

/**
 * Runtime-agnostic Strapi HTTP kernel contract (RFC 2).
 *
 * Exposes standard Web Fetch dispatch (`fetch`, `toFetchHandler`) alongside unified
 * route and middleware registration without any `node:http`, `node:stream`, or framework imports.
 */
export interface HttpKernel {
  fetch(request: Request): Promise<Response>;
  toFetchHandler(options?: FetchHandlerOptions): FetchHandler;
  routes(routes: Core.Router | Core.Route[]): this;
  replaceRoute(method: HttpMethod, path: string, route: Core.Route): this;
  matchRoute(method: string, path: string): MatchedRoute | undefined;
  use(...fns: HttpMiddleware[]): this;
  use(pattern: string, ...fns: HttpMiddleware[]): this;
  listRoutes(): RouteDescriptor[];
}
