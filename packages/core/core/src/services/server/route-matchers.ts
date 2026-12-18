import { Readable } from 'node:stream';
import Koa from 'koa';
import Router from '@koa/router';
import { Hono } from 'hono';
import type { Modules } from '@strapi/types';

import { applyContextHeadersToResponse, createHttpContext } from './http-context';
import { createKoaFetchHandler, extractSocketInfo, type NodeBindingsEnv } from './fetch-bridge';
import type { RouteRegistry } from './route-registry';
import requestCtx from '../request-context';

type HttpContext = Modules.Http.HttpContext;
type HttpHandler = Modules.Http.HttpHandler;
type HttpMiddleware = Modules.Http.HttpMiddleware;
type HttpMethod = Modules.Http.HttpMethod;

export interface RouteMatcherAdapter {
  /**
   * Matches and executes a Web Fetch `Request` against the compiled `RouteRegistry`.
   * Returns `undefined` when no registered route matches so callers can fall through
   * to a secondary pipeline.
   */
  match(request: Request, env?: unknown): Promise<Response | undefined>;
}

export const executePipeline = async (
  ctx: HttpContext,
  middlewares: readonly HttpMiddleware[],
  handler: HttpHandler
): Promise<Response> => {
  let index = -1;

  const dispatch = async (i: number): Promise<Response | void> => {
    if (i <= index) {
      throw new Error('next() called multiple times in Strapi HTTP middleware');
    }
    index = i;

    if (i < middlewares.length) {
      return middlewares[i](ctx, () => dispatch(i + 1));
    }

    return handler(ctx);
  };

  const result = await requestCtx.run(ctx, () => dispatch(0));
  if (result instanceof Response) {
    return applyContextHeadersToResponse(ctx, result);
  }

  return ctx.response.empty(204);
};

export const matchesMiddlewareScope = (
  scopePath: string | undefined,
  requestPath: string
): boolean => {
  if (!scopePath || scopePath === '/' || scopePath === '/*') {
    return true;
  }

  const normalized = scopePath.endsWith('/*') ? scopePath.slice(0, -2) : scopePath;
  return requestPath === normalized || requestPath.startsWith(`${normalized}/`);
};

/** Translates Strapi's path syntax into Hono's route pattern syntax. */
export const toHonoPath = (strapiPath: string): string => strapiPath;

/** Translates Strapi's path syntax into `@koa/router`'s pattern syntax. */
export const toKoaPath = (strapiPath: string): string => {
  if (strapiPath === '/*') {
    return '/(.*)';
  }
  if (strapiPath.endsWith('/*')) {
    return `${strapiPath.slice(0, -2)}/(.*)`;
  }
  return strapiPath;
};

const METHODS_WITHOUT_BODY = new Set(['GET', 'HEAD']);

const koaContextToFetchRequest = (koaCtx: Koa.Context): Request => {
  const protocol = koaCtx.secure ? 'https' : 'http';
  const host = koaCtx.headers.host || 'localhost';
  const url = `${protocol}://${host}${koaCtx.originalUrl || koaCtx.url || '/'}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(koaCtx.headers)) {
    if (value === undefined) {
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

  const method = (koaCtx.method || 'GET').toUpperCase();
  const controller = new AbortController();
  const onClose = () => {
    if (!koaCtx.res.writableEnded) {
      controller.abort();
    }
  };
  koaCtx.req.once('aborted', onClose);
  koaCtx.res.once('close', onClose);

  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers,
    signal: controller.signal,
  };

  if (!METHODS_WITHOUT_BODY.has(method)) {
    init.body = Readable.toWeb(koaCtx.req) as unknown as RequestInit['body'];
    init.duplex = 'half';
  }

  return new Request(url, init);
};

const writeFetchResponseToKoa = async (koaCtx: Koa.Context, response: Response): Promise<void> => {
  const setCookies =
    typeof (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie ===
    'function'
      ? (response.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
      : [];

  response.headers.forEach((value, key) => {
    if (key.toLowerCase() !== 'set-cookie') {
      koaCtx.set(key, value);
    }
  });

  if (setCookies.length > 0) {
    koaCtx.set('set-cookie', setCookies);
  }

  if (response.status === 204 || response.status === 205 || response.status === 304) {
    koaCtx.body = null;
    koaCtx.status = response.status;
    return;
  }

  if (response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    koaCtx.body = buffer.length > 0 ? buffer : null;
  } else {
    koaCtx.body = null;
  }

  // Assign status after body so Koa does not coerce 302/201 with null body to 204
  koaCtx.status = response.status;
};

/**
 * Koa middleware that compiles and dispatches Strapi's framework-agnostic `RouteRegistry`
 * directly inside Koa — proving Strapi's `HttpContext` and route grammar run cleanly on Koa
 * with zero Hono dependency.
 */
export const createKoaRegistryMiddleware = (registry: RouteRegistry): Koa.Middleware => {
  let compiledVersion = -1;
  let compiledMiddleware: Koa.Middleware | undefined;

  const compile = (): Koa.Middleware => {
    const router = new Router();
    const registeredMiddlewares = registry.getMiddlewares();

    for (const route of registry.getRoutes()) {
      const koaPath = toKoaPath(route.path);
      const methodKey = route.method.toLowerCase() as Lowercase<HttpMethod>;

      const routeHandler = async (koaCtx: Koa.Context) => {
        const rawParams = (koaCtx.params ?? {}) as Record<string, string | undefined>;
        const params: Record<string, string> = {};
        for (const [key, value] of Object.entries(rawParams)) {
          if (value !== undefined && key !== '0') {
            params[key] = value;
          }
        }

        const request = koaContextToFetchRequest(koaCtx);
        const ctx = createHttpContext({
          request,
          params,
          ip: koaCtx.ip,
          secure: koaCtx.secure,
          raw: {
            req: koaCtx.req,
            res: koaCtx.res,
            koa: koaCtx,
          },
        });

        const scopedMiddlewares = registeredMiddlewares
          .filter((entry) => matchesMiddlewareScope(entry.path, ctx.path))
          .map((entry) => entry.middleware);

        const chain = [...scopedMiddlewares, ...(route.middlewares ?? [])];
        const response = await executePipeline(ctx, chain, route.handler);
        await writeFetchResponseToKoa(koaCtx, response);
      };

      if (methodKey === 'all') {
        router.all(koaPath, routeHandler);
      } else {
        (router as unknown as Record<string, (...args: unknown[]) => void>)[methodKey](
          koaPath,
          routeHandler
        );
      }
    }

    compiledVersion = registry.version;
    compiledMiddleware = router.routes() as unknown as Koa.Middleware;
    return compiledMiddleware;
  };

  return async (koaCtx, next) => {
    const middleware =
      compiledMiddleware && compiledVersion === registry.version ? compiledMiddleware : compile();
    return middleware(koaCtx, next);
  };
};

/**
 * Koa-backed implementation of `RouteMatcherAdapter`.
 * Proves Strapi's `RouteRegistry` and `HttpContext` can execute identically behind `@koa/router`.
 */
export const createKoaRouteMatcher = (registry: RouteRegistry): RouteMatcherAdapter => {
  let compiledVersion = -1;
  let fetchHandler: ReturnType<typeof createKoaFetchHandler> | undefined;

  const compile = () => {
    const koaApp = new Koa();
    koaApp.use(createKoaRegistryMiddleware(registry));
    koaApp.use(async (koaCtx) => {
      koaCtx.status = 404;
      koaCtx.set('x-strapi-unmatched', '1');
    });

    compiledVersion = registry.version;
    fetchHandler = createKoaFetchHandler(koaApp);
    return fetchHandler;
  };

  return {
    async match(request: Request, env?: unknown): Promise<Response | undefined> {
      const handler =
        fetchHandler && compiledVersion === registry.version ? fetchHandler : compile();
      const response = await handler(
        request.clone(),
        extractSocketInfo(env as NodeBindingsEnv | undefined)
      );
      if (response.headers.get('x-strapi-unmatched') === '1') {
        return undefined;
      }
      return response;
    },
  };
};

/**
 * Hono-backed implementation of `RouteMatcherAdapter` (default v6 matcher).
 * Hono is strictly an internal implementation detail — routes and handlers only see `HttpContext`.
 */
export const createHonoRouteMatcher = (registry: RouteRegistry): RouteMatcherAdapter => {
  let compiledVersion = -1;
  let hono: Hono<{ Bindings: NodeBindingsEnv }> | undefined;

  const compile = () => {
    const app = new Hono<{ Bindings: NodeBindingsEnv }>();
    const registeredMiddlewares = registry.getMiddlewares();

    app.notFound(() => new Response(null, { status: 404, headers: { 'x-strapi-unmatched': '1' } }));

    for (const route of registry.getRoutes()) {
      const honoPath = toHonoPath(route.path);
      const methodKey = route.method.toLowerCase() as Lowercase<HttpMethod>;

      const routeHandler = async (c: any) => {
        const socketInfo = extractSocketInfo(c.env);
        const rawParams = c.req.param() as Record<string, string | undefined>;
        const params: Record<string, string> = {};
        for (const [key, value] of Object.entries(rawParams)) {
          if (value !== undefined) {
            params[key] = value;
          }
        }

        const ctx = createHttpContext({
          request: c.req.raw,
          params,
          ip: socketInfo?.remoteAddress,
          secure: socketInfo?.encrypted,
        });

        const scopedMiddlewares = registeredMiddlewares
          .filter((entry) => matchesMiddlewareScope(entry.path, ctx.path))
          .map((entry) => entry.middleware);

        const chain = [...scopedMiddlewares, ...(route.middlewares ?? [])];
        return executePipeline(ctx, chain, route.handler);
      };

      if (methodKey === 'all') {
        app.all(honoPath, routeHandler);
      } else {
        app.on(route.method, honoPath, routeHandler);
      }
    }

    compiledVersion = registry.version;
    hono = app;
    return app;
  };

  return {
    async match(request: Request, env?: unknown): Promise<Response | undefined> {
      const app = hono && compiledVersion === registry.version ? hono : compile();
      const response = await app.fetch(request, env as NodeBindingsEnv | undefined);
      if (response.headers.get('x-strapi-unmatched') === '1') {
        return undefined;
      }
      return response;
    },
  };
};
