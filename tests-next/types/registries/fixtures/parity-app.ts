// Strict-off parity: `strapi.app` keeps develop's `any`, so the code that `app-module.ts` rejects
// with strict types compiles. Compiled against develop too.
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare const strapi: Core.Strapi;

type IsAny<T> = 0 extends 1 & T ? true : false;

const appType: IsAny<Core.Strapi['app']> = true;
expectTypeOf(appType).branded.toEqualTypeOf<true>();

export async function rerunBootstrap() {
  await strapi.app.bootstrap({ strapi });
}

export function koaApplication(serverless: (options: { app: { callback(): unknown } }) => unknown) {
  strapi.app.use(() => {});
  serverless({ app: strapi.app });
}

export function storeOnApp(io: object) {
  strapi.app.io = io;
}

export function assign() {
  strapi.app = { routes: [] };
}
