import type { AppLifecycle, AppModule, Strapi as StrapiInstance } from '../strapi';
import type { Equal, Expect } from '../../../tests/helpers/assert';

// `strapi.app` is the application's `src/index` module (`loaders/src-index.ts` in `@strapi/core`),
// not the Koa application (`strapi.server.app`). Without strict types it stays `any`
// (`tests/strict-off/instance.ts`, and develop's pin in `app-module.test.ts`).
declare const appChecks: [
  Expect<Equal<StrapiInstance['app'], AppModule | undefined>>,
  // The module is missing before loading, without `src/index`, and after `destroy`.
  Expect<Equal<undefined extends StrapiInstance['app'] ? true : false, true>>,
  // `src/index` only has `register`, `bootstrap` and `destroy`, each optional.
  Expect<Equal<keyof AppModule, 'register' | 'bootstrap' | 'destroy'>>,
];
appChecks satisfies unknown;

declare const strapi: StrapiInstance;

const register: AppLifecycle | undefined = strapi.app?.register;
register satisfies unknown;
