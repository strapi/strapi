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
];
serverChecks satisfies unknown;

const koaMiddleware: Middleware = async (ctx, next) => {
  ctx.set('x-test', '1');
  await next();
};
const strapiMiddleware: Core.MiddlewareHandler = async (_ctx, next) => next();
const koaHelper = async (ctx: Context, next: Next) => next();

// A path-scoped middleware reads the route parameters (i18n, review workflows)
strapi.server.router.use('/content-manager/collection-types/:model', async (ctx, next) => {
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

// Strapi's context helpers are available in a route handler
strapi.server.router.post('/hook', async (ctx) => {
  if (ctx.query.secret !== 'x') {
    return ctx.badRequest('bad secret');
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
  if (ctx.state.user !== undefined) {
    await next();
  }
});
strapi.server.api('admin').use(koaMiddleware);
export const adminPaths = strapi.server
  .api('admin')
  .listRoutes()
  .map((layer) => layer.path);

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
  const names: string[] = layer.paramNames.map((param) => param.name);
  return [layer.opts.prefix, names];
});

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
// @ts-expect-error a handler cannot require a context the router does not provide
strapi.server.router.use(customContextHandler);
