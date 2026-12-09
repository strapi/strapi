import type { Core, UID } from '../../src';
import type { IsStrict } from '../../src/core/strictness';
import type {
  DevelopController,
  DevelopMiddlewareFactory,
  DevelopPolicy,
  DevelopService,
  Equal,
  Expect,
  SameValues,
} from './helpers';

declare const checks: [
  Expect<Equal<IsStrict, false>>,
  Expect<Equal<Core.ServiceFor<'plugin::legacy.example'>, DevelopService>>,
  Expect<Equal<Core.ControllerFor<'plugin::legacy.example'>, DevelopController>>,
  Expect<SameValues<Core.PolicyReference, string | { name: string; config: unknown }>>,
  Expect<
    SameValues<
      Core.MiddlewareReference,
      | string
      | Core.MiddlewareHandler
      | { name: string; config?: unknown }
      | { resolve: string; config?: unknown }
    >
  >,
  // Registered names are still listed for completion.
  Expect<Equal<'plugin::legacy.timer' extends Core.MiddlewareReference ? true : false, true>>,
  Expect<SameValues<Core.ServiceLookupName, UID.Service>>,
  Expect<SameValues<Core.ControllerLookupName, UID.Controller>>,
  // Unregistered literal names keep the legacy types: only strict types close them to `never`.
  Expect<Equal<Core.ServiceFor<'plugin::unregistered.example'>, DevelopService>>,
  Expect<Equal<Core.ControllerFor<'plugin::unregistered.example'>, DevelopController>>,
];
checks satisfies unknown;

declare const strapi: Core.Strapi;
strapi.service('plugin::legacy.example').anything();
strapi.plugin('legacy').service('example').anything();
strapi.services['plugin::legacy.example'].anything();
strapi.plugin('legacy').services.example.anything();
strapi.plugins.legacy.services.example.anything();
strapi.api('legacy').services.example.anything();

const controller = strapi.controller('plugin::legacy.example');
const pluginController = strapi.plugin('legacy').controller('example');
const config = strapi.config.get('plugin::legacy');
const pluginConfig = strapi.plugin('legacy').config('enabled');
const unregisteredService = strapi.plugin('legacy').service('unregistered');
const unregisteredController = strapi.plugin('unregistered').controller('example');
declare const results: [
  Expect<Equal<typeof unregisteredService, DevelopService>>,
  Expect<Equal<typeof unregisteredController, DevelopController>>,
  Expect<Equal<typeof controller, DevelopController>>,
  Expect<Equal<typeof pluginController, DevelopController>>,
  Expect<Equal<typeof config, unknown>>,
  Expect<Equal<typeof pluginConfig, unknown>>,
];
results satisfies unknown;

type Service = { custom(): string };
type Controller = { custom: Core.ControllerHandler<string> };
const service = strapi.plugin('legacy').service<Service>('example');
const explicitController = strapi.plugin('legacy').controller<Controller>('example');
service.custom() satisfies string;
// Full UID lookups keep develop's non-generic signatures.
// @ts-expect-error Root lookups take no type argument, as on develop.
strapi.service<Service>('plugin::unregistered.example');
// @ts-expect-error Root lookups take no type argument, as on develop.
strapi.controller<Controller>('plugin::unregistered.example');
const fullUidService = strapi.service('plugin::unregistered.example');
const fullUidController = strapi.controller('plugin::unregistered.example');
declare const fullUidChecks: [
  Expect<Equal<typeof fullUidService, DevelopService>>,
  Expect<Equal<typeof fullUidController, DevelopController>>,
];
fullUidChecks satisfies unknown;
explicitController.custom satisfies Core.ControllerHandler<string>;
const contextualService: Service = strapi.plugin('legacy').service('example');
const contextualController: Controller = strapi.plugin('legacy').controller('example');
contextualService.custom() satisfies string;
contextualController.custom satisfies Core.ControllerHandler<string>;

// Generic forwarding and assigned implementations keep the pre-registry behavior.
const forward = <T extends Service>(name: string): T => strapi.plugin('legacy').service(name);
forward<Service>('example').custom() satisfies string;
// @ts-expect-error An assigned implementation must satisfy every explicit service generic.
strapi.plugin('legacy').service = () => ({ custom: () => 'value' });
// @ts-expect-error An assigned implementation must satisfy every explicit controller generic.
strapi.plugin('legacy').controller = () => ({ custom: () => 'value' });
// @ts-expect-error An assigned implementation must satisfy every explicit config generic.
strapi.config.get = () => 'value';

const policies: Core.PolicyReference[] = [
  'global::unregistered',
  'plugin::legacy.hasRole',
  { name: 'plugin::legacy.hasRole', config: false },
];
const route: Core.RouteInputFor<{ example: Controller }> = {
  method: 'GET',
  path: '/',
  handler: 'example.custom',
  config: {
    policies: [
      'global::unregistered',
      'plugin::legacy.hasRole',
      { name: 'plugin::legacy.hasRole', config: {} },
    ],
  },
};
// Without strict types, a typed route config takes the policy forms of the core router action
// config: a `{ name, config }` policy's config is an object.
// @ts-expect-error A `PolicyReference` config is `unknown`, not an object.
route.config = { policies };
// Explicit controller maps still check handler names with strict types disabled.
// @ts-expect-error The controller map has no missing action.
route.handler = 'example.missing';

// Policy and API module lookups keep their develop types: `Policy`, the legacy service and
// controller, and `any` for plugin policies, which only the plugin index signature provides.
declare const dynamicName: string;
const registeredPolicy = strapi.policy('plugin::legacy.hasRole');
const unregisteredPolicy = strapi.policy('global::unregistered');
const dynamicPolicy = strapi.policy(dynamicName);
// @ts-expect-error Root lookups take no type argument, as on develop.
strapi.policy<Core.PolicyHandler>('global::unregistered');
const pluginPolicy = strapi.plugin('legacy').policy('hasRole');
const apiService = strapi.api('legacy').service('example');
const apiController = strapi.api('legacy').controller('example');
const explicitApiService = strapi.api('legacy').service<Service>('example');
const contextualApiService: Service = strapi.api('legacy').service('example');
declare const policyAndApiChecks: [
  Expect<Equal<typeof registeredPolicy, DevelopPolicy>>,
  Expect<Equal<typeof unregisteredPolicy, DevelopPolicy>>,
  Expect<Equal<typeof dynamicPolicy, DevelopPolicy>>,
  Expect<Equal<Core.PluginOf<'legacy'>['policy'], any>>,
  Expect<Equal<typeof pluginPolicy, any>>,
  Expect<Equal<typeof apiService, DevelopService>>,
  Expect<Equal<typeof apiController, DevelopController>>,
  Expect<Equal<typeof explicitApiService, Service>>,
  Expect<Equal<typeof contextualApiService, Service>>,
];
policyAndApiChecks satisfies unknown;

// Members a plugin does not declare keep the index signature's `any`, as on develop.
const legacyUndeclared = strapi.plugin('legacy').anything;
const legacyUndeclaredProvider = strapi.plugin('legacy').provider;
declare const catchAllChecks: [
  Expect<Equal<Core.PluginOf<'legacy'>['anything'], any>>,
  Expect<Equal<typeof legacyUndeclared, any>>,
  Expect<Equal<typeof legacyUndeclaredProvider, any>>,
];
catchAllChecks satisfies unknown;

// Middleware lookups keep their develop types: `MiddlewareFactory`, and `any` for plugin middlewares,
// which only the plugin index signature provides. Typed routes accept any middleware name.
const registeredMiddleware = strapi.middleware('plugin::legacy.timer');
const unregisteredMiddleware = strapi.middleware('global::unregistered');
const dynamicMiddleware = strapi.middleware(dynamicName);
// @ts-expect-error Root lookups take no type argument, as on develop.
strapi.middleware<Core.MiddlewareFactory>('global::unregistered');
const pluginMiddleware = strapi.plugin('legacy').middleware('timer');
declare const middlewareChecks: [
  Expect<Equal<typeof registeredMiddleware, DevelopMiddlewareFactory>>,
  Expect<Equal<typeof unregisteredMiddleware, DevelopMiddlewareFactory>>,
  Expect<Equal<typeof dynamicMiddleware, DevelopMiddlewareFactory>>,
  Expect<Equal<typeof pluginMiddleware, any>>,
  Expect<Equal<'middleware' extends keyof Core.Module ? true : false, false>>,
];
middlewareChecks satisfies unknown;
// @ts-expect-error Modules have no middleware lookup without strict types, as on develop.
strapi.api('legacy').middleware('audit');
const middlewareRoute: Core.RouteInputFor<{ example: Controller }> = {
  method: 'GET',
  path: '/',
  handler: 'example.custom',
  config: {
    middlewares: [
      'global::unregistered',
      'plugin::legacy.timer',
      { name: 'plugin::legacy.timer', config: {} },
      { name: 'api::legacy.audit', config: {} },
      async (ctx, next) => next(),
    ],
  },
};
middlewareRoute satisfies unknown;
// Without strict types, a typed route config takes the middleware forms of the core router action
// config: `{ name, config }` with an object config, and no `{ resolve, config }` form.
// @ts-expect-error A middleware config is an object.
middlewareRoute.config = { middlewares: [{ name: 'plugin::legacy.timer', config: false }] };
// @ts-expect-error A middleware reference by name takes a config.
middlewareRoute.config = { middlewares: [{ name: 'api::legacy.audit' }] };
// @ts-expect-error No `{ resolve, config }` middleware without strict types.
middlewareRoute.config = { middlewares: [{ resolve: './src/custom', config: {} }] };

// Modules have no policy lookup, as on develop; plugins keep the `any` of their index signature.
// @ts-expect-error Modules have no policy lookup without strict types, as on develop.
strapi.api('legacy').policy('hasRole');
// @ts-expect-error Modules have no policy lookup without strict types, as on develop.
strapi.admin.policy('unregistered');
declare const modulePolicyChecks: [
  Expect<Equal<'policy' extends keyof Core.Module ? true : false, false>>,
  Expect<Equal<Core.PluginOf<'legacy'>['policy'], any>>,
  // The plugin name does not change the plugin type without strict types.
  Expect<Equal<Core.PluginOf<'legacy'>, Core.Plugin>>,
];
modulePolicyChecks satisfies unknown;

// Without strict types, policies keep develop's contravariant config check.
declare const rolePolicy: Core.Policy<{ role: string }>;
// @ts-expect-error A policy that needs a config is not assignable to `Policy<unknown>`.
const anyConfigPolicy: Core.Policy = rolePolicy;
anyConfigPolicy satisfies unknown;

// Root lookups print develop's parameters exactly, even with registered names in the program:
// completion lists are strict-only.
type RootLookupParameter<TKey extends keyof Core.Strapi> = Core.Strapi[TKey] extends (
  name: infer TName
) => unknown
  ? TName
  : never;
declare const rootLookupChecks: [
  Expect<Equal<RootLookupParameter<'service'>, UID.Service>>,
  Expect<Equal<RootLookupParameter<'controller'>, UID.Controller>>,
  Expect<Equal<RootLookupParameter<'policy'>, string>>,
  Expect<Equal<RootLookupParameter<'middleware'>, string>>,
  Expect<Equal<RootLookupParameter<'plugin'>, string>>,
  Expect<Equal<RootLookupParameter<'api'>, string>>,
  Expect<Equal<RootLookupParameter<'hook'>, string>>,
  Expect<Equal<Core.Strapi['log'], import('@strapi/logger').Logger>>,
];
rootLookupChecks satisfies unknown;
