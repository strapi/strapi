// The `src/index` module of an application that adds a member besides its lifecycles. The loader
// stops the application at startup on such a key (`loaders/src-index.ts` in @strapi/core, and its
// `src-index.vitest.test.ts`), so `defineApp` and `Core.AppModule` reject it, with and without
// strict types. Compiled alone, and with `app-module.ts`.
import { defineApp } from '@strapi/strapi';
import type { Core } from '@strapi/strapi';

export default defineApp({
  register({ strapi }) {
    strapi.log.info('registered');
  },
  async bootstrap({ strapi }) {
    strapi.log.info('bootstrapped');
  },
  // @ts-expect-error `src/index` only has `register`, `bootstrap` and `destroy`: startup fails on other keys.
  helper() {
    return 1;
  },
});

export const plainModule = {
  register() {},
  // @ts-expect-error The same module written without the helper.
  helper() {
    return 1;
  },
} satisfies Core.AppModule;
