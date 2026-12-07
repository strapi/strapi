/**
 * Type-level regression tests for the application's `src/index` module (`Core.AppModule`),
 * compiled by `yarn test:ts` (tsc -p tsconfig.json). Each block must compile; `@ts-expect-error`
 * marks the shapes that must keep failing.
 */
import type { Core } from '../..';

type Assert<T extends true> = T;
type IsEqual<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

// `strapi.app` is the loaded `src/index` module. It is undefined before the load and after destroy.
true satisfies Assert<IsEqual<Core.Strapi['app'], Core.AppModule | undefined>>;

// Each lifecycle has its own type: the call shape of the plugin lifecycle, with `this: void`.
true satisfies Assert<IsEqual<NonNullable<Core.AppModule['register']>, Core.AppLifecycle>>;
true satisfies Assert<IsEqual<NonNullable<Core.AppModule['bootstrap']>, Core.AppLifecycle>>;
true satisfies Assert<IsEqual<NonNullable<Core.AppModule['destroy']>, Core.AppLifecycle>>;
true satisfies Assert<IsEqual<Parameters<Core.AppLifecycle>, [{ strapi: Core.Strapi }]>>;
true satisfies Assert<IsEqual<ThisParameterType<Core.AppLifecycle>, void>>;
true satisfies Assert<IsEqual<ReturnType<Core.AppLifecycle>, unknown>>;

// A plain object checked with `satisfies` gets `{ strapi }` typed, with no helper.
export const plainApp = {
  register({ strapi }) {
    true satisfies Assert<IsEqual<typeof strapi, Core.Strapi>>;
  },
  bootstrap({ strapi }) {
    // @ts-expect-error Strapi calls each lifecycle detached from the module: `this` is undefined.
    this.register?.({ strapi });
  },
} satisfies Core.AppModule;
