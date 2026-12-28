import compose from 'koa-compose';
import type Koa from 'koa';
import type { Modules } from '@strapi/types';

import {
  createStandaloneHttpContext,
  standaloneContextToWebResponse,
  wrapMiddlewareForWebResponse,
  type CreateStandaloneHttpContextInput,
} from './http-context';
import { MalformedRouteParamError, type RouteRegistry } from './route-registry';
import requestCtx from '../request-context';

type HttpContext = Modules.Http.HttpContext;
type HttpMiddleware = Modules.Http.HttpMiddleware;
type HttpNext = Modules.Http.HttpNext;

const runScopedAndRoute = async (
  ctx: HttpContext,
  scoped: ReturnType<RouteRegistry['matchMiddlewares']>,
  routeParams: Record<string, string> | undefined,
  routeHandler: HttpMiddleware | undefined,
  next: HttpNext
): Promise<unknown> => {
  const stack: HttpMiddleware[] = scoped.map(({ middleware, params: scopeParams }) => {
    const wrapped = wrapMiddlewareForWebResponse(middleware);
    return (innerCtx, innerNext) => {
      innerCtx.params = { ...scopeParams, ...(routeParams ?? {}) };
      return wrapped(innerCtx, innerNext);
    };
  });

  if (routeHandler) {
    const wrappedRoute = wrapMiddlewareForWebResponse(routeHandler);
    stack.push((innerCtx, innerNext) => {
      innerCtx.params = { ...(routeParams ?? {}) };
      return wrappedRoute(innerCtx, innerNext);
    });
  }

  if (stack.length === 0) {
    return next();
  }

  return compose(stack as any)(ctx as any, next);
};

/**
 * Creates the single unified Koa dispatch middleware backed by Strapi's `RouteRegistry`.
 * Mounted inside Koa's middleware stack in `server.mount()` — AFTER all global
 * `config/middlewares.ts` middlewares (`strapi::errors`, `strapi::security`, `strapi::cors`,
 * `strapi::body`, `strapi::public`, etc.).
 */
export const createKoaRouteDispatchMiddleware = (registry: RouteRegistry): Koa.Middleware => {
  return async (koaCtx, next) => {
    const ctx = koaCtx as unknown as HttpContext;

    let matched;
    let scoped;

    try {
      matched = registry.match(koaCtx.method, koaCtx.path);
      scoped = registry.matchMiddlewares(koaCtx.path);
    } catch (error) {
      if (error instanceof MalformedRouteParamError) {
        return ctx.badRequest(error.message);
      }
      throw error;
    }

    if (matched?.matched && matched.entry) {
      ctx.state.matchedRoute = matched.entry.path;
      ctx.params = { ...matched.params };
      return runScopedAndRoute(ctx, scoped, matched.params, matched.entry.handler, next);
    }

    if (matched && !matched.matched && matched.allowedMethods.length > 0) {
      ctx.set('Allow', matched.allowedMethods.join(', '));
      if (koaCtx.method.toUpperCase() === 'OPTIONS') {
        ctx.status = 204;
      } else {
        ctx.status = 405;
      }
      return;
    }

    if (scoped.length > 0) {
      return runScopedAndRoute(ctx, scoped, undefined, undefined, next);
    }

    return next();
  };
};

/**
 * Executes a standard Web Fetch `Request` directly against Strapi's `RouteRegistry` and
 * standalone `HttpContext` with ZERO Koa dependency.
 * Used by the Koa-free conformance test suite to verify engine independence.
 */
export const executeStandaloneRequest = async (
  registry: RouteRegistry,
  request: Request,
  options: Omit<CreateStandaloneHttpContextInput, 'request'> & {
    globalMiddlewares?: readonly HttpMiddleware[];
  } = {}
): Promise<Response> => {
  const { globalMiddlewares = [], ...ctxOptions } = options;
  const ctx = createStandaloneHttpContext({ request, ...ctxOptions });

  const dispatchRoute: HttpMiddleware = async (innerCtx, innerNext) => {
    let matched;
    let scoped;

    try {
      matched = registry.match(innerCtx.method, innerCtx.path);
      scoped = registry.matchMiddlewares(innerCtx.path);
    } catch (error) {
      if (error instanceof MalformedRouteParamError) {
        innerCtx.badRequest(error.message);
        return;
      }
      throw error;
    }

    if (matched?.matched && matched.entry) {
      innerCtx.state.matchedRoute = matched.entry.path;
      innerCtx.params = { ...matched.params };
      return runScopedAndRoute(innerCtx, scoped, matched.params, matched.entry.handler, innerNext);
    }

    if (matched && !matched.matched && matched.allowedMethods.length > 0) {
      innerCtx.set('Allow', matched.allowedMethods.join(', '));
      if (innerCtx.method.toUpperCase() === 'OPTIONS') {
        innerCtx.status = 204;
      } else {
        innerCtx.status = 405;
      }
      return;
    }

    if (scoped.length > 0) {
      return runScopedAndRoute(innerCtx, scoped, undefined, undefined, innerNext);
    }

    return innerNext();
  };

  const pipeline = [
    ...globalMiddlewares.map((mw) => wrapMiddlewareForWebResponse(mw)),
    dispatchRoute,
  ];

  await requestCtx.run(ctx, () => compose(pipeline as any)(ctx as any, async () => {}));

  return standaloneContextToWebResponse(ctx);
};
