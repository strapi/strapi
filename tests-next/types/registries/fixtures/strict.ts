import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare const app: Core.Strapi;

const locales = app.plugin('i18n').service('locales');
const defaultLocale = locales.getDefaultLocale();
expectTypeOf(defaultLocale).branded.toEqualTypeOf<Promise<string | null>>();
// @ts-expect-error The return type includes null.
defaultLocale satisfies Promise<string>;
// @ts-expect-error The registered service has no arbitrary members.
locales.missing();
// @ts-expect-error Full UID lookup uses the same service contract.
app.service('plugin::i18n.locales').missing();
// @ts-expect-error The global instance uses the same service contract.
strapi.plugin('i18n').service('locales').missing();

declare const locale: { id: number; code: string; name: string | null; isDefault: 'stale' };
const withDefault = locales.setIsDefault(locale);
expectTypeOf(withDefault).branded.toEqualTypeOf<
  Promise<{
    id: number;
    code: string;
    name: string | null;
    isDefault: boolean;
  }>
>();
const updated = locales.update({ id: 1 }, { name: 'French' });
expectTypeOf(updated).branded.toEqualTypeOf<
  Promise<{ id: string | number; code: string; name: string | null } | null>
>();
// @ts-expect-error Locale codes cannot change after creation.
locales.update({ id: 1 }, { code: 'fr' });
// @ts-expect-error A locale code is required at creation.
locales.create({ name: 'French' });

const controller = app.plugin('i18n').controller('locales');
expectTypeOf(controller.listLocales).branded.toEqualTypeOf<Core.ControllerHandler>();
// @ts-expect-error Registered controllers have no arbitrary actions.
controller.missing satisfies unknown;
const isoLocales = app.controller('plugin::i18n.iso-locales');
expectTypeOf(isoLocales.listIsoLocales).branded.toEqualTypeOf<Core.ControllerHandler>();
// @ts-expect-error Full UID lookup preserves the controller contract.
isoLocales.missing satisfies unknown;
const contentTypes = app.controller('plugin::i18n.content-types');
expectTypeOf(
  contentTypes.getNonLocalizedAttributes
).branded.toEqualTypeOf<Core.ControllerHandler>();
const jobs = app.plugin('i18n').controller('ai-localization-jobs');
expectTypeOf(jobs.getJobForCollectionType).branded.toEqualTypeOf<Core.ControllerHandler>();

({
  policies: [
    'admin::isAuthenticatedAdmin',
    'admin::isTelemetryEnabled',
    'plugin::content-manager.hasPermissions',
    {
      name: 'plugin::content-manager.hasPermissions',
      config: { actions: ['plugin::content-manager.explorer.read'], hasAtLeastOne: true },
    },
  ],
}) satisfies Core.RouteConfigFor;

({
  // @ts-expect-error An application must register its policies when the switch is on.
  policies: ['global::unregistered'],
}) satisfies Core.RouteConfigFor;
({
  // @ts-expect-error Registered policy names reject typos.
  policies: ['admin::isAuthenticatedAdmn'],
}) satisfies Core.RouteConfigFor;
({
  // @ts-expect-error Content-manager's policy contract checks its optional config.
  policies: [{ name: 'plugin::content-manager.hasPermissions', config: { hasAtLeastOne: 'yes' } }],
}) satisfies Core.RouteConfigFor;

/** `true` only for `unknown`: `any` and every other type give `false`. */
declare function exactlyUnknown<T>(
  value: T
): [unknown] extends [T] ? (0 extends 1 & T ? false : true) : false;

// Unregistered literal names resolve to `unknown` in the emitted declarations too.
expectTypeOf(
  exactlyUnknown(app.service('plugin::i18n.unregistered'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin('i18n').service('unregistered'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin('unregistered').service('greeting'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.controller('plugin::i18n.unregistered'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin('i18n').controller('unregistered'))
).branded.toEqualTypeOf<true>();
// @ts-expect-error Unregistered literal names expose no members.
app.plugin('i18n').service('unregistered').anything();

// Explicit generics use the type argument.
const explicitService = app.plugin('i18n').service<{ greet(): string }>('unregistered');
expectTypeOf(explicitService.greet()).branded.toEqualTypeOf<string>();
const explicitFullUidService = app.service<{ greet(): string }>('plugin::i18n.unregistered');
expectTypeOf(explicitFullUidService.greet()).branded.toEqualTypeOf<string>();
const explicitFullUidController = app.controller<{ list: Core.ControllerHandler }>(
  'api::unregistered.items'
);
expectTypeOf(explicitFullUidController.list).branded.toEqualTypeOf<Core.ControllerHandler>();
// @ts-expect-error The explicit contract has no arbitrary members.
explicitFullUidService.anything();

// Dynamic names cannot be validated, so they resolve to `unknown` too.
declare const dynamicName: string;
declare const patternUid: `plugin::i18n.${string}`;
// Template expressions keep matching the UID patterns next to an explicit contract.
app.service<{ find(): void }>(`api::${dynamicName}.${dynamicName}`).find();
expectTypeOf(
  app.controller<Core.Controller>(`admin::${dynamicName}`)
).branded.toEqualTypeOf<Core.Controller>();
expectTypeOf(exactlyUnknown(app.plugin('i18n').service(dynamicName))).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin(dynamicName).service('greeting'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin(dynamicName).service('locales'))
).branded.toEqualTypeOf<true>();
expectTypeOf(exactlyUnknown(app.service(patternUid))).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin('i18n').controller(dynamicName))
).branded.toEqualTypeOf<true>();

// Bundled admin contracts cover the permission service.
const permission = app.service('admin::permission');
// Loose on purpose: the bundled contract resolves to a function, not any; its signature is the admin package's.
expectTypeOf(permission.actionProvider.registerMany).not.toBeAny();
expectTypeOf(permission.actionProvider.registerMany).toExtend<(...args: never[]) => unknown>();
// @ts-expect-error The admin permission contract has no arbitrary members.
permission.missing();

// Plural accessors resolve registered keys to the same contracts as the singular lookups.
const pluralLocales = app.services['plugin::i18n.locales'];
const singularLocales = app.service('plugin::i18n.locales');
expectTypeOf(pluralLocales).branded.toEqualTypeOf<typeof singularLocales>();
expectTypeOf(singularLocales).branded.toEqualTypeOf<typeof pluralLocales>();
expectTypeOf(pluralLocales.getDefaultLocale()).branded.toEqualTypeOf<Promise<string | null>>();
// @ts-expect-error Plural lookups use the registered service contract.
pluralLocales.missing();
const pluginLocales = app.plugin('i18n').services.locales;
expectTypeOf(pluginLocales.getDefaultLocale()).branded.toEqualTypeOf<Promise<string | null>>();
// @ts-expect-error Plugin maps use the registered service contract.
pluginLocales.missing();
// @ts-expect-error The plugins map resolves `PluginOf<'i18n'>` for registered plugins.
app.plugins.i18n.services.locales.missing();
// @ts-expect-error The global instance uses the same plural contracts.
strapi.plugin('i18n').services.locales.missing();
expectTypeOf(
  app.controllers['plugin::i18n.locales'].listLocales
).branded.toEqualTypeOf<Core.ControllerHandler>();
// @ts-expect-error Plural controller lookups use the registered contract.
app.plugin('i18n').controllers.locales.missing satisfies unknown;
// @ts-expect-error Bundled admin contracts cover the plural accessors too.
app.services['admin::permission'].missing();

// Unregistered and dynamic service keys resolve to `unknown`, like `strapi.service(uid)`: they have
// no contract. Other unregistered and dynamic keys keep the legacy types: records cannot close
// literal keys only. With `noUncheckedIndexedAccess`, only these index-signature reads include
// `undefined`.
// @ts-expect-error Unregistered services have no contract.
app.services['plugin::i18n.unregistered']?.anything();
// @ts-expect-error Dynamic service keys have no contract.
app.services[dynamicName]?.anything();
// @ts-expect-error Dynamic plugin service keys have no contract.
app.plugin('i18n').services[dynamicName]?.anything();
// @ts-expect-error Services of a dynamic plugin have no contract.
app.plugins[dynamicName]?.services.greeting?.anything();
expectTypeOf(app.controllers[dynamicName]?.anything).branded.toEqualTypeOf<
  Core.ControllerHandler | undefined
>();
// @ts-expect-error Unregistered keys may be absent.
app.controllers['plugin::i18n.unregistered'].anything satisfies unknown;
for (const service of Object.values(app.plugin(dynamicName).services)) {
  // @ts-expect-error Iterated services are `unknown`: narrow before use.
  service.anything();
}
// The raw admin services have no contract: `strapi.admin` is the plain module, and its `services`
// map holds raw entries, such as factories. The services registry resolves their contracts.
// @ts-expect-error Raw admin services are `unknown`.
app.admin.services.permission?.anything();
// Loose on purpose: the bundled contract resolves to an object, not any; its members are the admin package's.
expectTypeOf(app.service('admin::permission').engine).not.toBeAny();
expectTypeOf(app.service('admin::permission').engine).toExtend<object>();

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface AppServices {
        'api::strict-fixture.items': { count(): number };
      }
      interface AppControllers {
        'api::strict-fixture.items': { find: Core.ControllerHandler };
      }
      interface AppPolicies {
        'api::strict-fixture.isOwner': { field: string };
      }
    }
  }
}

// Operands wrapped in a tuple: TypeScript's error type (an unresolved type, printed as `any`)
// would otherwise make the comparison true for any other operand.
type Equal<T, U> =
  (<V>() => V extends [T] ? 1 : 2) extends <V>() => V extends [U] ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type FixturePolicy = Core.PolicyHandler<{ custom: true }>;

// Policy lookups resolve registered names to a policy that receives their config contract.
// `strapi.policy` takes full names, plugin lookups relative names, as at runtime.
const adminPolicy = app.policy('admin::isAuthenticatedAdmin');
const permissionsPolicy = app.policy('plugin::content-manager.hasPermissions');
const pluginPermissionsPolicy = app.plugin('content-manager').policy('hasPermissions');
declare const policyChecks: [
  Expect<Equal<typeof adminPolicy, Core.Policy<undefined>>>,
  Expect<
    Equal<
      typeof permissionsPolicy,
      Core.Policy<Core.PolicyConfigFor<'plugin::content-manager.hasPermissions'>>
    >
  >,
  Expect<Equal<typeof pluginPermissionsPolicy, typeof permissionsPolicy>>,
];
policyChecks satisfies unknown;
expectTypeOf(exactlyUnknown(app.policy('global::unregistered'))).branded.toEqualTypeOf<true>();
expectTypeOf(exactlyUnknown(app.policy('hasPermissions'))).branded.toEqualTypeOf<true>();
expectTypeOf(exactlyUnknown(app.policy(dynamicName))).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin('content-manager').policy('unregistered'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin('content-manager').policy(dynamicName))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.plugin(dynamicName).policy('hasPermissions'))
).branded.toEqualTypeOf<true>();
const explicitPolicy = app.policy<FixturePolicy>('global::unregistered');
const explicitPluginPolicy = app.plugin('i18n').policy<FixturePolicy>('unregistered');
declare const explicitPolicyChecks: [
  Expect<Equal<typeof explicitPolicy, FixturePolicy>>,
  Expect<Equal<typeof explicitPluginPolicy, FixturePolicy>>,
];
explicitPolicyChecks satisfies unknown;
// @ts-expect-error A type annotation on the result does not replace the type argument.
const contextualPolicy: FixturePolicy = app.policy('global::unregistered');
contextualPolicy satisfies unknown;

// API module lookups resolve registered names relative to the API.
expectTypeOf(app.api('strict-fixture').service('items').count()).branded.toEqualTypeOf<number>();
// @ts-expect-error API service lookups use the registered contract.
app.api('strict-fixture').service('items').missing();
expectTypeOf(
  app.api('strict-fixture').controller('items').find
).branded.toEqualTypeOf<Core.ControllerHandler>();
// @ts-expect-error API controller lookups use the registered contract.
app.api('strict-fixture').controller('items').missing satisfies unknown;
expectTypeOf(
  exactlyUnknown(app.api('strict-fixture').service('unregistered'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.api('strict-fixture').controller('unregistered'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.api('strict-fixture').service(dynamicName))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.api(dynamicName).controller('items'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  app.api('strict-fixture').service<{ greet(): string }>('unregistered').greet()
).branded.toEqualTypeOf<string>();
expectTypeOf(
  app.api('unregistered').controller<{ list: Core.ControllerHandler }>('items').list
).branded.toEqualTypeOf<Core.ControllerHandler>();
// @ts-expect-error A type annotation on the result does not replace the type argument.
const contextualApiService: { greet(): string } = app.api('strict-fixture').service('unregistered');
contextualApiService satisfies unknown;

// API module policy lookups resolve relative names, like plugin lookups.
const apiPolicy = app.api('strict-fixture').policy('isOwner');
const explicitApiPolicy = app.api('strict-fixture').policy<FixturePolicy>('unregistered');
declare const apiPolicyChecks: [
  Expect<Equal<typeof apiPolicy, Core.Policy<{ field: string }>>>,
  Expect<Equal<typeof explicitApiPolicy, FixturePolicy>>,
];
apiPolicyChecks satisfies unknown;
expectTypeOf(
  exactlyUnknown(app.api('strict-fixture').policy('unregistered'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.api('strict-fixture').policy('api::strict-fixture.isOwner'))
).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.api('strict-fixture').policy(dynamicName))
).branded.toEqualTypeOf<true>();
expectTypeOf(exactlyUnknown(app.api(dynamicName).policy('isOwner'))).branded.toEqualTypeOf<true>();
// @ts-expect-error A type annotation on the result does not replace the type argument.
const contextualApiPolicy: FixturePolicy = app.api('strict-fixture').policy('unregistered');
contextualApiPolicy satisfies unknown;

// With strict types, the router of `strapi.server` is typed in an application. Strapi's context
// helpers come from the Koa augmentation of `@strapi/core`: Koa's `DefaultContext` has an `any`
// index signature, so a helper that is not declared would still compile, as `any`.
type IsAny<T> = 0 extends 1 & T ? true : false;
app.server.router.use('/articles/:id', async (ctx, next) => {
  const routerContextChecks: [
    Expect<Equal<IsAny<typeof ctx>, false>>,
    Expect<Equal<typeof ctx.params, Record<string, string>>>,
    Expect<Equal<IsAny<typeof ctx.badRequest>, false>>,
    Expect<
      Equal<Parameters<typeof ctx.badRequest>, [response?: string | object, details?: object]>
    >,
  ] = [true, true, true, true];
  routerContextChecks satisfies unknown;
  if (ctx.params.id === '') {
    return ctx.badRequest('missing id');
  }
  return next();
});
// @ts-expect-error The router is not a number.
const routerIsNotANumber: number = app.server.router;
routerIsNotANumber satisfies unknown;
// @ts-expect-error A number is not a middleware.
app.server.api('content-api').use(42);
