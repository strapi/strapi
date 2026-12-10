// @program settings.d.ts
import { expectTypeOf } from 'expect-type';
import type {} from '@strapi/admin/strapi-server';
import type {} from '@strapi/content-manager/strapi-server';
import type {} from '@strapi/i18n/strapi-server';
// Generated `plugins.d.ts` loads the declarations of the JavaScript users-permissions plugin.
import type {} from '@strapi/plugin-users-permissions/strapi-server';
import type { Core } from '@strapi/strapi';

// With strict types, a type argument on a name with a registered contract must extend that contract:
// the lookup then returns the type argument. Otherwise the result is
// `Core.TypeArgumentOnRegisteredName<name>`, which fails where it is used. TypeScript does not infer
// the name when a type argument is given, so the error is on the first use of the result.

declare const app: Core.Strapi;
type LocaleService = Strapi.Registries.PackageServices['plugin::i18n.locales'];
type LocalesController = Strapi.Registries.PackageControllers['plugin::i18n.locales'];
type Other = { other(): string };
type OtherController = { other: Core.ControllerHandler };

// The registered contract itself compiles, through the root and the plugin lookups.
expectTypeOf(
  app.service<LocaleService>('plugin::i18n.locales').getDefaultLocale()
).branded.toEqualTypeOf<Promise<string | null>>();
expectTypeOf(app.plugin('i18n').service<LocaleService>('locales').find).branded.toEqualTypeOf<
  LocaleService['find']
>();
app.plugin('i18n').controller<LocalesController>('locales').listLocales satisfies unknown;

// A subtype with more members compiles, and the lookup returns it.
type ExtendedLocaleService = LocaleService & { extra(): number };
expectTypeOf(
  app.service<ExtendedLocaleService>('plugin::i18n.locales').extra()
).branded.toEqualTypeOf<number>();
const extended = app.plugin('i18n').service<ExtendedLocaleService>('locales');
expectTypeOf(extended.extra()).branded.toEqualTypeOf<number>();
expectTypeOf(extended).branded.toEqualTypeOf<ExtendedLocaleService>();

// `any` extends every contract and is returned, on purpose: GraphQL's own lookups pass it so that
// their published types stay develop's `any`.
const anyService = app.plugin('i18n').service<any>('locales');
anyService.anything satisfies unknown;

// An unrelated type fails, through the root and the plugin lookups.
const rootService = app.service<Other>('plugin::i18n.locales');
expectTypeOf(rootService).branded.toEqualTypeOf<
  Core.TypeArgumentOnRegisteredName<'plugin::i18n.locales'>
>();
// @ts-expect-error The type argument must extend the registered contract of `plugin::i18n.locales`.
rootService.other();
// @ts-expect-error The result is not the type argument.
rootService satisfies Other;
const pluginService = app.plugin('i18n').service<Other>('locales');
expectTypeOf(pluginService).branded.toEqualTypeOf<
  Core.TypeArgumentOnRegisteredName<'plugin::i18n.locales'>
>();
// @ts-expect-error The type argument must extend the registered contract of `plugin::i18n.locales`.
pluginService.other();
// @ts-expect-error The registered contract is not returned either.
pluginService.getDefaultLocale();
// @ts-expect-error The type argument must extend the registered contract of `plugin::i18n.locales`.
app.controller<OtherController>('plugin::i18n.locales').other satisfies unknown;
// @ts-expect-error The type argument must extend the registered contract of `plugin::i18n.locales`.
app.plugin('i18n').controller<OtherController>('locales').other satisfies unknown;

// A partial contract fails: here a locales service without its other members.
type PartialLocaleService = Pick<LocaleService, 'find'>;
// @ts-expect-error The type argument must extend the registered contract of `plugin::i18n.locales`.
app.plugin('i18n').service<PartialLocaleService>('locales').find satisfies unknown;
// @ts-expect-error The type argument must extend the registered contract of `plugin::i18n.locales`.
app.service<PartialLocaleService>('plugin::i18n.locales').find satisfies unknown;

// Policies and middlewares: a handler or factory of another config fails.
type TypedPolicy = Core.Policy<{ unrelated: true }>;
// @ts-expect-error The type argument must extend the registered contract of `admin::hasPermissions`.
app.policy<TypedPolicy>('admin::hasPermissions') satisfies TypedPolicy;
type TypedFactory = Core.MiddlewareFactory<{ unrelated: true }>;
// @ts-expect-error The type argument must extend the registered contract of `strapi::body`.
app.middleware<TypedFactory>('strapi::body') satisfies TypedFactory;
app
  .plugin('users-permissions')
  .middleware<TypedFactory>('rateLimit')
  // @ts-expect-error The type argument must extend the registered contract of `plugin::users-permissions.rateLimit`.
  .call(undefined);

// Without a type argument, a registered name resolves to its contract.
expectTypeOf(app.service('plugin::i18n.locales').getDefaultLocale()).branded.toEqualTypeOf<
  Promise<string | null>
>();
expectTypeOf(app.plugin('i18n').service('locales').getDefaultLocale()).branded.toEqualTypeOf<
  Promise<string | null>
>();
expectTypeOf(
  app.plugin('i18n').controller('locales').listLocales
).branded.toEqualTypeOf<Core.ControllerHandler>();
// An expected type, of an annotation or a cast, is not a type argument: the contract still applies.
const annotated: LocaleService = app.service('plugin::i18n.locales');
expectTypeOf(annotated).branded.toEqualTypeOf<LocaleService>();
const cast = app.plugin('i18n').service('locales') as ExtendedLocaleService;
expectTypeOf(cast.extra()).branded.toEqualTypeOf<number>();

// A name without a registered contract keeps any type argument, and is `unknown` without one.
expectTypeOf(
  app.service<Other>('plugin::i18n.unregistered').other()
).branded.toEqualTypeOf<string>();
expectTypeOf(
  app.plugin('i18n').service<Other>('unregistered').other()
).branded.toEqualTypeOf<string>();
app.controller<OtherController>('api::unregistered.unregistered').other satisfies unknown;
// The lookups return `NoInfer<T>`, which expect-type's equality reads as another structure than
// `T` for a union such as a policy: the policy is checked assignable both ways instead.
const unregisteredPolicy = app.policy<TypedPolicy>('global::unregistered');
expectTypeOf(unregisteredPolicy).not.toBeAny();
expectTypeOf(unregisteredPolicy).toExtend<TypedPolicy>();
expectTypeOf<TypedPolicy>().toExtend<typeof unregisteredPolicy>();
expectTypeOf(app.middleware<TypedFactory>('global::unregistered')).not.toBeAny();
expectTypeOf(app.middleware<TypedFactory>('global::unregistered')).toEqualTypeOf<TypedFactory>();
const unregistered = app.service('plugin::i18n.unregistered');
// @ts-expect-error Without a type argument, a name without a contract is `unknown`.
unregistered.other();
declare const dynamicUid: `plugin::${string}.${string}`;
expectTypeOf(app.service<Other>(dynamicUid).other()).branded.toEqualTypeOf<string>();

// Users-permissions is JavaScript and registers no service or controller contracts: its lookups keep
// any type argument.
expectTypeOf(
  app.plugin('users-permissions').service<Other>('jwt').other()
).branded.toEqualTypeOf<string>();
expectTypeOf(
  app.service<Other>('plugin::users-permissions.jwt').other()
).branded.toEqualTypeOf<string>();
app.plugin('users-permissions').controller<OtherController>('auth').other satisfies unknown;
app.controller<OtherController>('plugin::users-permissions.auth').other satisfies unknown;
