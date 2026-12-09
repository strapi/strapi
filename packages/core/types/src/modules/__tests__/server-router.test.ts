/**
 * Type-level regression tests, compiled by `yarn test:ts` (tsc -p tsconfig.json, strict types on).
 * With strict types, `strapi.server.router`, `strapi.server.listRoutes()` and
 * `strapi.server.api(...)` are typed by the router types written in `modules/server.ts`, not by
 * `@types/koa__router` (a devDependency, so apps would see `any`). The patterns below come from
 * Strapi's own code and must compile; `@ts-expect-error` marks the uses that must keep failing.
 * `@strapi/core` checks that its `@koa/router` instances fit these types (`createServer` returns
 * `Core.Strapi['server']`, and `@strapi/core` compiles with strict types).
 * `tests/strict-off/server.ts` checks that `strapi.server` is unchanged without strict types.
 */
import type { Context, Middleware, Next, ParameterizedContext, DefaultState } from 'koa';

import type { Equal, Expect } from '../../../tests/helpers/assert';
import type { Core, Modules } from '../..';

declare const strapi: Core.Strapi;

declare const serverChecks: [
  Expect<Equal<Core.Strapi['server'], Modules.Server.StrictServer>>,
  Expect<Equal<Core.Strapi['server']['router'], Modules.Server.Router>>,
  Expect<Equal<ReturnType<Core.Strapi['server']['listRoutes']>, Modules.Server.RouterLayer[]>>,
  Expect<Equal<ReturnType<Core.Strapi['server']['api']>, Modules.Server.StrictAPI>>,
  // The strict variants list the same members as the strict-off ones: a member added to one of them
  // must be added to the other.
  Expect<Equal<keyof Modules.Server.StrictServer, keyof Modules.Server.Server>>,
  Expect<Equal<keyof Modules.Server.StrictAPI, keyof Modules.Server.API>>,
];
serverChecks satisfies unknown;

const koaMiddleware: Middleware = async (ctx, next) => {
  ctx.set('x-test', '1');
  await next();
};
const strapiMiddleware: Core.MiddlewareHandler = async (_ctx, next) => next();
const koaHelper = async (ctx: Context, next: Next) => next();

type IsAny<T> = 0 extends 1 & T ? true : false;

// A path-scoped middleware reads the route parameters (i18n, review workflows). The context and its
// parameters are typed, not `any`: an assignment to `string` alone would compile with `any`.
strapi.server.router.use('/content-manager/collection-types/:model', async (ctx, next) => {
  const contextChecks: [
    Expect<Equal<IsAny<typeof ctx>, false>>,
    Expect<Equal<typeof ctx.params, Record<string, string>>>,
    Expect<Equal<typeof ctx.router, Modules.Server.Router>>,
  ] = [true, true, true];
  contextChecks satisfies unknown;
  const model: string = ctx.params.model;
  if (ctx.method === 'POST' && model === 'api::article.article') {
    ctx.set('x-model', model);
  }
  return next();
});

// A route with a Strapi middleware handler, and a router middleware with a Koa one (vite watch)
strapi.server.router.get('/admin/:path*', strapiMiddleware);
strapi.server.router.use('/admin', koaMiddleware);
strapi.server.router.use('/x', (ctx, next) => koaHelper(ctx, next));

// A route handler reads the request and sets the body. Strapi's context helpers, such as
// `ctx.badRequest`, are declared by `@strapi/core` (`declare module 'koa'`), which this program does
// not load: here they would only compile through the `any` index signature of Koa's `DefaultContext`,
// so this test does not use them.
strapi.server.router.post('/hook', async (ctx) => {
  if (ctx.query.secret !== 'x') {
    ctx.status = 400;
    return;
  }
  ctx.body = { ok: true };
});

// A handler annotated with Koa's `Context`, with or without the route parameters
strapi.server.router.use('/a/:id', async (ctx: Context, next: Next) => next());
strapi.server.router.get('/a/:id', async (ctx: Context & { params: { id: string } }) => {
  ctx.body = ctx.params.id;
});

// Find and remove a route from the stack (vite watch)
const { stack } = strapi.server.router;
const index = stack.findIndex((layer) => layer.path === '/admin/:path*');
if (index > -1) {
  stack.splice(index, 1);
}

// List the routes (`strapi routes:list`)
export const report = strapi.server
  .mount()
  .listRoutes()
  .filter((layer) => layer.methods.length > 0 && layer.regexp.test('/api/x'))
  .map((layer) => `${layer.methods.join('|')} ${layer.path} ${layer.name ?? ''}`);

// Middleware on the content API and the admin API (admin `register`)
strapi.server.api('content-api').use(async (ctx, next) => {
  const apiContextChecks: [Expect<Equal<typeof ctx.params, Record<string, string>>>] = [true];
  apiContextChecks satisfies unknown;
  if (ctx.state.user !== undefined) {
    await next();
  }
});
strapi.server.api('admin').use(koaMiddleware);
export const adminPaths = strapi.server
  .api('admin')
  .listRoutes()
  .map((layer) => layer.path);

// `use` returns the API or server it is called on, as `routes` and `mount` do, so a chained call
// keeps a narrower type.
interface ExtendedAPI extends Modules.Server.StrictAPI {
  extra(): void;
}
interface ExtendedServer extends Modules.Server.StrictServer {
  extra(): void;
}
declare const extendedAPI: ExtendedAPI;
declare const extendedServer: ExtendedServer;
extendedAPI.use(koaMiddleware).extra();
extendedServer.use(koaMiddleware).extra();
declare const chainChecks: [
  Expect<Equal<ReturnType<ExtendedAPI['use']>, ExtendedAPI>>,
  Expect<Equal<ReturnType<ExtendedAPI['routes']>, ExtendedAPI>>,
];
chainChecks satisfies unknown;

// Less common router members
strapi.server.router.prefix('/v2');
strapi.server.router.param('id', (id, ctx, next) => {
  ctx.state.id = id;
  return next();
});
strapi.server.router.redirect('/old', '/new', 301);
strapi.server.router.register('/x', ['GET'], async (ctx) => {
  ctx.body = ctx.router.url('x', { id: 1 });
});
strapi.server.router.get<{ user: string }>('/typed', async (ctx) => {
  ctx.body = ctx.state.user;
});
strapi.server.listRoutes().forEach((layer) => {
  // A parameter is a `path-to-regexp` 6 key: an unnamed group, as in `/(.*)`, has an index as name.
  const names: Array<string | number> = layer.paramNames.map((param) => param.name);
  const optional = layer.paramNames.some((param) => param.modifier === '?');
  return [layer.opts.prefix, names, optional];
});
// @ts-expect-error a parameter name may be an index, not only a string
export const paramNames: string[] = strapi.server.listRoutes()[0].paramNames.map((p) => p.name);
// @ts-expect-error `optional` is a field of the older `path-to-regexp` keys, not of version 6
export const optionalParam = strapi.server.listRoutes()[0].paramNames[0].optional;

// The router middleware go into the Koa app, and a router can be mounted on an API
strapi.server.app.use(strapi.server.router.routes());
strapi.server.app.use(strapi.server.router.allowedMethods({ throw: true }));
declare const pluginRouter: Modules.Server.Router;
strapi.server.api('content-api').mount(pluginRouter);

// @ts-expect-error the router is not a number
export const notANumber: number = strapi.server.router;

// @ts-expect-error the router has no such method
strapi.server.router.notAMethod();

// @ts-expect-error a layer has no such field
strapi.server.listRoutes().map((layer) => layer.notAField);

// @ts-expect-error a layer's methods are a list, not a string
export const methods: string = strapi.server.listRoutes()[0].methods;

// @ts-expect-error a number is not a middleware
strapi.server.api('content-api').use(42);

// @ts-expect-error a string is not a middleware
strapi.server.router.use('/x', 'not a middleware');

// @ts-expect-error a route path is a string, a RegExp or a list of them
strapi.server.router.get(42, strapiMiddleware);

// @ts-expect-error `mount` takes a router, not route definitions
strapi.server.api('admin').mount([{ method: 'GET', path: '/x', handler: 'x.y' }]);

const customContextHandler = async (
  ctx: ParameterizedContext<DefaultState, { custom: number }>,
  next: Next
) => next();
// @ts-expect-error a middleware cannot require a context the router does not provide
strapi.server.router.use(customContextHandler);
// A route infers its extra context from the handler (the `U` type argument of `RouterVerb`), as
// `@types/koa__router` does, so the same handler compiles on `get`.
strapi.server.router.get('/custom', customContextHandler);
// Without an annotation, nothing is inferred and the context stays typed: `U` defaults to `unknown`,
// not `any`, which would turn the whole context into `any`.
strapi.server.router.get('/plain/:id', async (ctx) => {
  const routeContextChecks: [
    Expect<Equal<IsAny<typeof ctx>, false>>,
    Expect<Equal<typeof ctx.params, Record<string, string>>>,
  ] = [true, true];
  routeContextChecks satisfies unknown;
  // @ts-expect-error a route parameter is a string (with `U = any`, `ctx` would be `any`)
  const id: number = ctx.params.id;
  return id;
});
// An annotated handler pins `U` by inference, whatever its default: the annotation is checked.
strapi.server.router.get(
  '/custom/:id',
  async (ctx: ParameterizedContext<DefaultState, { custom: number }>) => {
    // @ts-expect-error `custom` is a number
    const custom: string = ctx.custom;
    return custom;
  }
);
strapi.server.router.get('named', '/named/:id', async (ctx) => {
  const namedRouteContextChecks: [Expect<Equal<IsAny<typeof ctx>, false>>] = [true];
  namedRouteContextChecks satisfies unknown;
});
