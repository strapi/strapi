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
