/**
 * Type-level tests of the `Strapi` class's own lookups with a type argument
 * (`this.middleware<T>(name)`), compiled by `yarn test:ts` (tsc -p tsconfig.json, strict types on)
 * and excluded from the build. Like `Core.Strapi`, the class returns a type argument on a registered
 * name only when it extends the registered contract of that name, not of any other registered name.
 * The middlewares this package registers (`src/types`) are the registered names of this program.
 */
import type { Core } from '@strapi/types';

import type Strapi from '../Strapi';

type BodyFactory = Core.MiddlewareFactory<Core.MiddlewareConfigFor<'strapi::body'>>;
// The contract of `strapi::errors`, which takes no config.
type ErrorsFactory = Core.MiddlewareFactory<undefined>;

export const lookups = (strapi: Strapi) => {
  // The contract itself and a subtype compile, and the lookup returns the type argument.
  strapi.middleware<BodyFactory>('strapi::body') satisfies BodyFactory;
  strapi.middleware<BodyFactory & { extra: true }>('strapi::body').extra satisfies true;
  strapi.middleware<ErrorsFactory>('strapi::errors') satisfies ErrorsFactory;

  // The type argument is checked against the contract of the name passed, not of any other
  // registered name: `ErrorsFactory` is the contract of `strapi::errors`, not of `strapi::body`.
  const body = strapi.middleware<ErrorsFactory>('strapi::body');
  // @ts-expect-error The type argument must extend the registered contract of `strapi::body`.
  body(undefined, { strapi: {} as Core.Strapi });
  // @ts-expect-error A factory of an unrelated config is refused.
  strapi.middleware<Core.MiddlewareFactory<{ unrelated: true }>>('strapi::body')({
    unrelated: true,
  });

  // Without a type argument, a registered name resolves to its contract, also with an expected
  // type, and an unregistered name takes any type argument.
  strapi.middleware('strapi::body') satisfies BodyFactory;
  const annotated: BodyFactory = strapi.middleware('strapi::body');
  const cast = strapi.middleware('strapi::body') as BodyFactory & { extra: true };
  strapi.middleware<ErrorsFactory>('global::unregistered') satisfies ErrorsFactory;
  strapi.service<{ other(): void }>('plugin::core-type-lab.unregistered').other();

  return { annotated, cast };
};
