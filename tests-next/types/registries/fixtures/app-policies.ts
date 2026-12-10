// Strict mode with a generated `policies.ts`, written by the consumer test from `app/src`.
import { expectTypeOf } from 'expect-type';
import { factories, type Core } from '@strapi/strapi';

declare const app: Core.Strapi;

/** `true` only for `unknown`: `any` and every other type give `false`. */
declare function exactlyUnknown<T>(
  value: T
): [unknown] extends [T] ? (0 extends 1 & T ? false : true) : false;
type Config<TUID extends keyof Strapi.Registries.AppPolicies> = Strapi.Registries.AppPolicies[TUID];

// The registered value is the config contract: the handler's second parameter, for both forms.
expectTypeOf<Config<'global::isOwner'>>().branded.toEqualTypeOf<{ field: string }>();
expectTypeOf<Config<'api::article.has-role'>>().branded.toEqualTypeOf<{ roles: string[] }>();
// No config parameter takes no config; an untyped JS policy accepts any config.
expectTypeOf<Config<'global::isPublic'>>().branded.toEqualTypeOf<undefined>();
// Every config field is optional: the contract is kept as declared.
expectTypeOf<Config<'global::hasHeader'>>().branded.toEqualTypeOf<{ header?: string }>();
declare const legacy: Config<'global::legacy'>;
expectTypeOf(exactlyUnknown(legacy)).branded.toEqualTypeOf<true>();

// Lookups receive the config contract.
const isOwner = app.policy('global::isOwner');
expectTypeOf(isOwner).branded.toEqualTypeOf<Core.Policy<{ field: string }>>();
// @ts-expect-error The registered policy does not take another config.
isOwner satisfies Core.Policy<{ other: number }>;
expectTypeOf(app.policies['api::article.has-role']).branded.toEqualTypeOf<
  Core.Policy<{ roles: string[] }>
>();

type Controllers = { article: { find: Core.ControllerHandler } };

({
  routes: [
    {
      method: 'GET',
      path: '/articles',
      handler: 'article.find',
      config: {
        policies: [
          { name: 'global::isOwner', config: { field: 'author' } },
          'global::isPublic',
          // Runtime passes `{}` to a policy named alone, so an all-optional config may be left out.
          'global::hasHeader',
          { name: 'global::hasHeader' },
          { name: 'global::hasHeader', config: { header: 'x-api-key' } },
          'global::legacy',
          { name: 'global::legacy', config: { anything: true } },
          { name: 'has-role', config: { roles: ['editor'] } },
          { name: 'api::article.has-role', config: { roles: ['editor'] } },
          // Bundled package policies stay accepted next to application policies.
          'admin::isAuthenticatedAdmin',
        ],
      },
    },
  ],
}) satisfies Core.RouterInputFor<Controllers, 'api::article'>;

({
  // @ts-expect-error A required config cannot be left out.
  policies: ['global::isOwner'],
}) satisfies Core.RouteConfigFor<'api::article'>;
({
  // @ts-expect-error A required config cannot be left out of the `{ name }` form either.
  policies: [{ name: 'global::isOwner' }],
}) satisfies Core.RouteConfigFor<'api::article'>;
({
  // A name-only reference to an all-optional config, as in the QA report.
  policies: ['global::hasHeader'],
}) satisfies Core.RouteConfigFor<'api::article'>;
({
  // @ts-expect-error An optional config is still checked.
  policies: [{ name: 'global::hasHeader', config: { header: 1 } }],
}) satisfies Core.RouteConfigFor<'api::article'>;
({
  // @ts-expect-error The config is checked against the handler's second parameter.
  policies: [{ name: 'global::isOwner', config: { field: 1 } }],
}) satisfies Core.RouteConfigFor<'api::article'>;
({
  // @ts-expect-error The `{ handler, validator }` form is checked the same way.
  policies: [{ name: 'api::article.has-role', config: { role: 'editor' } }],
}) satisfies Core.RouteConfigFor<'api::article'>;
({
  // @ts-expect-error Unknown policies are rejected.
  policies: ['global::isMissing'],
}) satisfies Core.RouteConfigFor<'api::article'>;

// A core router config checks each route config the same way.
factories.createCoreRouter('api::article.article', {
  config: {
    find: {
      policies: [
        { name: 'global::isOwner', config: { field: 'author' } },
        'global::hasHeader',
        { name: 'has-role', config: { roles: ['editor'] } },
      ],
    },
  },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error Unknown policies are rejected in a core router config.
  config: { find: { policies: ['global::isMissing'] } },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error A required config cannot be left out of a core router config.
  config: { findOne: { policies: ['global::isOwner'] } },
});
