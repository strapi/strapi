// `strapi.app` with strict types: the application's `src/index` module (`Core.AppModule`), or
// `undefined` before loading, without a `src/index` default export and after `destroy`. Its own
// program, with `strapi-strict.d.ts` and the fixture application `app-module/src/index.ts`.
// The patterns come from published applications. `parity-app.ts` compiles the same code without
// strict types, where `strapi.app` stays develop's `any`.
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare const strapi: Core.Strapi;

// Operands wrapped in a tuple: an unresolved type would otherwise compare equal to anything.
type Equal<T, U> =
  (<V>() => V extends [T] ? 1 : 2) extends <V>() => V extends [U] ? 1 : 2 ? true : false;

const appType: Equal<Core.Strapi['app'], Core.AppModule | undefined> = true;
expectTypeOf(appType).branded.toEqualTypeOf<true>();

// A test re-runs the application bootstrap.
export async function rerunBootstrap() {
  await strapi.app?.bootstrap?.({ strapi });
  // @ts-expect-error `strapi.app` is undefined before loading and after `destroy`.
  await strapi.app.bootstrap?.({ strapi });
  // @ts-expect-error A `src/index` module may leave out `bootstrap`.
  await strapi.app?.bootstrap({ strapi });
  // A cast written against develop's `any` keeps compiling.
  await (
    strapi.app as { bootstrap: (context: { strapi: Core.Strapi }) => Promise<void> }
  ).bootstrap({ strapi });
}

// Code written for Strapi v3, where `strapi.app` was the Koa application.
export function koaApplication(serverless: (options: { app: { callback(): unknown } }) => unknown) {
  // @ts-expect-error `strapi.app` is not the Koa application: that is `strapi.server.app`.
  strapi.app?.use(() => {});
  // @ts-expect-error `strapi.app` is not the Koa application.
  serverless({ app: strapi.app });
  serverless({ app: strapi.server.app });
}

// A value stored on the module after loading.
export function storeOnApp(io: object) {
  if (strapi.app !== undefined) {
    // @ts-expect-error A member assigned after loading is not typed: keep the value in a service.
    strapi.app.io = io;
  }
}

// What `detect-customizations.ts` in @strapi/core reads.
export const registerDefined: boolean =
  strapi.app !== undefined && typeof strapi.app.register === 'function';

// The loader and `destroy` assign it.
export function assign(module: Core.AppModule) {
  strapi.app = module;
  strapi.app = undefined;
  // @ts-expect-error The loader rejects a module with another key.
  strapi.app = { routes: [] };
}
