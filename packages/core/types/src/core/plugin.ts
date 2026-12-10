import type { PropertyPath } from 'lodash';
import type { ControllerFor, RegisteredControllerUID } from './controller';
import type {
  MiddlewareConfigFor,
  MiddlewareFactory,
  RegisteredMiddlewareName,
} from './middleware';
import type { Module, ModuleOf } from './module';
import type { Route } from './route';
import type { PluginRoutes, Router } from './router';
import type { Policy, PolicyConfigFor, RegisteredPolicyName } from './policy';
import type { RegisteredServiceUID, ServiceFor } from './service';
import type {
  ConfigDefaultValue,
  ConfigFor,
  ConfigNamespace,
  ConfigPathLookup,
  ConfigPathSuggestion,
} from './strapi';
import type { SuggestedString } from '../utils/string';
import type { IsStrict, RegisteredNameSignatures, RegisteredRecord } from './strictness';

/** Names of the plugin's entries in a registry keyed by full UID (`plugin::<plugin>.<name>`). */
type PluginEntryNames<TUID, TPlugin extends string> = string extends TPlugin
  ? never
  : TUID extends `plugin::${TPlugin}.${infer TName}`
    ? TName
    : never;

type ServiceNames<TPlugin extends string> = PluginEntryNames<RegisteredServiceUID, TPlugin>;

type ControllerNames<TPlugin extends string> = PluginEntryNames<RegisteredControllerUID, TPlugin>;

type PolicyNames<TPlugin extends string> = PluginEntryNames<RegisteredPolicyName, TPlugin>;

type MiddlewareNames<TPlugin extends string> = PluginEntryNames<RegisteredMiddlewareName, TPlugin>;

type PluginConfigNamespace<TPlugin extends string> = string extends TPlugin
  ? never
  : Extract<`plugin::${TPlugin}`, ConfigNamespace>;

/** Top-level keys of the plugin's registered config contract, listed for completion. */
type PluginConfigKey<TPlugin extends string> = [PluginConfigNamespace<TPlugin>] extends [never]
  ? never
  : keyof ConfigFor<PluginConfigNamespace<TPlugin>> & string;

/** Any plugin config key. Top-level keys of the registered contract are listed for completion. */
type PluginConfigPath<TPlugin extends string> =
  SuggestedString<PluginConfigKey<TPlugin>> | Exclude<PropertyPath, string>;

/** Completion candidates for a partially typed dotted path of the plugin's config contract, e.g. `'init.debug'`. */
type PluginConfigPathSuggestion<TPlugin extends string, TKey> = [
  PluginConfigNamespace<TPlugin>,
] extends [never]
  ? never
  : ConfigPathSuggestion<ConfigFor<PluginConfigNamespace<TPlugin>>, TKey>;

/** The registered value when `TKey` is a key or dotted path of the plugin's config contract, `T` otherwise. */
type PluginConfigLookup<TPlugin extends string, TKey, T, TDefault = undefined> = [
  PluginConfigNamespace<TPlugin>,
] extends [never]
  ? T
  : PluginConfigPath<TPlugin> extends TKey
    ? T
    : TKey extends string
      ? ConfigPathLookup<PluginConfigNamespace<TPlugin>, TKey, T, TDefault>
      : T;

/**
 * The registered contract when `TServiceName` is a registered service of the plugin, `T` otherwise.
 * `T` is an explicit generic (`service<MyService>('name')`), or `unknown` by default.
 */
type PluginServiceLookup<TPlugin extends string, TServiceName, T> =
  SuggestedString<ServiceNames<TPlugin>> extends TServiceName
    ? T
    : TServiceName extends ServiceNames<TPlugin>
      ? ServiceFor<`plugin::${TPlugin}.${TServiceName}`>
      : T;

/**
 * The registered contract when `TControllerName` is a registered controller of the plugin, `T` otherwise.
 * `T` is an explicit generic (`controller<MyController>('name')`), or `unknown` by default.
 */
type PluginControllerLookup<TPlugin extends string, TControllerName, T> =
  SuggestedString<ControllerNames<TPlugin>> extends TControllerName
    ? T
    : TControllerName extends ControllerNames<TPlugin>
      ? ControllerFor<`plugin::${TPlugin}.${TControllerName}`>
      : T;

/**
 * The registered policy when `TPolicyName` is a registered policy of the plugin, `T` otherwise.
 * `T` is an explicit generic (`policy<MyPolicy>('name')`), or `unknown` by default.
 */
type PluginPolicyLookup<TPlugin extends string, TPolicyName, T> =
  SuggestedString<PolicyNames<TPlugin>> extends TPolicyName
    ? T
    : TPolicyName extends PolicyNames<TPlugin>
      ? Policy<PolicyConfigFor<Extract<`plugin::${TPlugin}.${TPolicyName}`, RegisteredPolicyName>>>
      : T;

/**
 * The registered middleware when `TMiddlewareName` is a registered middleware of the plugin, `T`
 * otherwise. `T` is an explicit generic (`middleware<MyFactory>('name')`), or `unknown` by default.
 */
type PluginMiddlewareLookup<TPlugin extends string, TMiddlewareName, T> =
  SuggestedString<MiddlewareNames<TPlugin>> extends TMiddlewareName
    ? T
    : TMiddlewareName extends MiddlewareNames<TPlugin>
      ? MiddlewareFactory<
          MiddlewareConfigFor<
            Extract<`plugin::${TPlugin}.${TMiddlewareName}`, RegisteredMiddlewareName>
          >
        >
      : T;

/**
 * Any key when the plugin has no registered config contract, `never` otherwise.
 * An unknown key of a registered plugin keeps a non-widening literal default (rare, accepted).
 */
type LegacyPluginConfigPath<TName extends string> = [PluginConfigNamespace<TName>] extends [never]
  ? PropertyPath
  : never;

/**
 * The plugin's `policy` lookup with strict mode. Without it, `policy` keeps the `any` of the plugin
 * index signature, as on develop.
 */
type StrictPluginPolicyGetter<TName extends string> = {
  /**
   * Resolves the registered policy of the relative name `name`, i.e. `plugin::<plugin>.<name>` as
   * at runtime, which receives its config contract, `unknown` for a name without one. A type
   * argument (`policy<MyPolicy>(name)`) on a name without a registered contract is returned as is.
   * On a registered name, it must extend the registered contract, and is then returned as is;
   * otherwise the result is `Core.TypeArgumentOnRegisteredName`, which fails where it is used.
   * Registered names are listed for completion.
   */
  policy: RegisteredNameSignatures<
    {
      [TPolicyName in PolicyNames<TName>]: Policy<
        PolicyConfigFor<Extract<`plugin::${TName}.${TPolicyName}`, RegisteredPolicyName>>
      >;
    },
    `plugin::${TName}.`
  > & {
    <
      T = unknown,
      TPolicyName extends SuggestedString<PolicyNames<TName>> = SuggestedString<PolicyNames<TName>>,
    >(
      name: TPolicyName
    ): PluginPolicyLookup<TName, TPolicyName, NoInfer<T>>;
  };
};

/**
 * The plugin's `middleware` lookup with strict mode. Without it, `middleware` keeps the `any` of the
 * plugin index signature, as on develop.
 */
type StrictPluginMiddlewareGetter<TName extends string> = {
  /**
   * Resolves the registered middleware of the relative name `name`, i.e. `plugin::<plugin>.<name>`
   * as at runtime, a factory that receives its config contract, `unknown` for a name without one. A
   * type argument (`middleware<MyFactory>(name)`) on a name without a registered contract is
   * returned as is. On a registered name, it must extend the registered contract, and is then
   * returned as is; otherwise the result is `Core.TypeArgumentOnRegisteredName`, which fails where
   * it is used. Registered names are listed for completion.
   */
  middleware: RegisteredNameSignatures<
    {
      [TMiddlewareName in MiddlewareNames<TName>]: MiddlewareFactory<
        MiddlewareConfigFor<
          Extract<`plugin::${TName}.${TMiddlewareName}`, RegisteredMiddlewareName>
        >
      >;
    },
    `plugin::${TName}.`
  > & {
    <
      T = unknown,
      TMiddlewareName extends SuggestedString<MiddlewareNames<TName>> = SuggestedString<
        MiddlewareNames<TName>
      >,
    >(
      name: TMiddlewareName
    ): PluginMiddlewareLookup<TName, TMiddlewareName, NoInfer<T>>;
  };
};

type StrictPluginConfigGetter<TName extends string> = {
  /** Reads the config of a plugin without a registered contract, as without strict mode. */
  config<T = unknown>(key: LegacyPluginConfigPath<TName>, defaultVal?: T): NoInfer<T>;
  /**
   * Reads a key or dotted path of the plugin config. A registered contract resolves the value type.
   * Editors list its top-level keys, then the keys under the path being typed.
   *
   * A defined default replaces `undefined` in the result; `null` values are preserved.
   */
  config<
    T = unknown,
    TKey extends PluginConfigPath<TName> = PluginConfigPath<TName>,
    TArgs extends [] | [ConfigDefaultValue] = [] | [PluginConfigLookup<TName, TKey, T> | undefined],
  >(
    key: TKey | PluginConfigPathSuggestion<TName, TKey>,
    ...args: TArgs & ([] | [defaultVal: PluginConfigLookup<TName, TKey, T> | undefined])
  ): PluginConfigLookup<TName, TKey, NoInfer<T>, NoInfer<TArgs[0]>>;
};

/**
 * The provider registered for the plugin, if any, the application's entry first; otherwise
 * `provider` stays on the index, as `unknown`.
 */
type StrictPluginProvider<TName extends string> =
  TName extends keyof Strapi.Registries.AppPluginProviders
    ? { provider: Strapi.Registries.AppPluginProviders[TName] }
    : TName extends keyof Strapi.Registries.PackagePluginProviders
      ? { provider: Strapi.Registries.PackagePluginProviders[TName] }
      : unknown;

/**
 * The `Module` members of a plugin. With strict types enabled, the lookups and `config` are the
 * plugin's own.
 */
type PluginModule<TName extends string> = IsStrict extends false
  ? Omit<Module, 'routes'>
  : Omit<
      ModuleOf<`plugin::${TName}`>,
      'routes' | 'service' | 'config' | 'controller' | 'policy' | 'middleware'
    >;

/**
 * The plugin's own members. With strict types enabled, registered names of the plugin resolve to
 * their contracts. Without them, members outside `Module`, such as `policy` and `middleware`, are
 * `any`, as on develop.
 */
type PluginMembers<TName extends string> = IsStrict extends false
  ? {
      routes: Route[] | Record<string, Router>;
      [key: string]: any;
    }
  : {
      /**
       * The routers as the plugin declared them until Strapi registers the routes, in the bootstrap
       * phase; the routers built from them after. Check `Array.isArray` first, then read them with
       * `routesOf` (`@strapi/utils`).
       */
      routes: PluginRoutes;
      /**
       * Resolves the registered contract of the service `name`, i.e. `plugin::<plugin>.<name>`,
       * `unknown` for a name without one. A type argument (`service<MyService>(name)`) on a name
       * without a registered contract is returned as is. On a registered name, it must extend the
       * registered contract, and is then returned as is; otherwise the result is
       * `Core.TypeArgumentOnRegisteredName`, which fails where it is used. Registered names are
       * listed for completion.
       */
      service: RegisteredNameSignatures<
        {
          [TServiceName in ServiceNames<TName>]: ServiceFor<`plugin::${TName}.${TServiceName}`>;
        },
        `plugin::${TName}.`
      > & {
        <
          T = unknown,
          TServiceName extends SuggestedString<ServiceNames<TName>> = SuggestedString<
            ServiceNames<TName>
          >,
        >(
          name: TServiceName
        ): PluginServiceLookup<TName, TServiceName, NoInfer<T>>;
      };
      /**
       * Resolves the registered contract of the controller `name`, i.e. `plugin::<plugin>.<name>`,
       * `unknown` for a name without one. A type argument (`controller<MyController>(name)`) on a
       * name without a registered contract is returned as is. On a registered name, it must extend
       * the registered contract, and is then returned as is; otherwise the result is
       * `Core.TypeArgumentOnRegisteredName`, which fails where it is used. Registered names are
       * listed for completion.
       */
      controller: RegisteredNameSignatures<
        {
          [
            TControllerName in ControllerNames<TName>
          ]: ControllerFor<`plugin::${TName}.${TControllerName}`>;
        },
        `plugin::${TName}.`
      > & {
        <
          T = unknown,
          TControllerName extends SuggestedString<ControllerNames<TName>> = SuggestedString<
            ControllerNames<TName>
          >,
        >(
          name: TControllerName
        ): PluginControllerLookup<TName, TControllerName, NoInfer<T>>;
      };
      /**
       * Keys the plugin object does not declare: `undefined` at runtime unless a plugin sets them.
       * A registered provider is typed by `provider`; an unregistered one is `unknown`.
       */
      [key: string]: unknown;
    } & StrictPluginConfigGetter<TName> &
      StrictPluginPolicyGetter<TName> &
      StrictPluginMiddlewareGetter<TName> &
      StrictPluginProvider<TName>;

/**
 * The loaded plugin `TName`. With strict types enabled, a literal `TName` types its lookups and maps
 * from the registries. Without them, every plugin keeps develop's type, so mocks and
 * `@ts-expect-error` lines written for develop keep compiling, and `config` defaults infer widening
 * literals, e.g. `let limit = config('limit', 10)` is a `number`.
 */
export type PluginOf<TName extends string> = PluginModule<TName> & PluginMembers<TName>;

/**
 * A loaded plugin of any name. Not generic, so it prints `Plugin` as on develop; `PluginOf<name>`
 * types a plugin from the registries.
 */
export type Plugin = PluginModule<string> & PluginMembers<string>;

/** The plugin name of a `plugin::<plugin>.<name>` UID or a `plugin::<plugin>` config namespace. */
type PluginNameOf<TUID> = TUID extends `plugin::${infer TPlugin}.${string}`
  ? TPlugin
  : TUID extends `plugin::${infer TPlugin}`
    ? TPlugin
    : never;

/** Plugins with at least one registered service, controller, policy, middleware or config contract. */
export type RegisteredPluginName = PluginNameOf<
  | RegisteredServiceUID
  | RegisteredControllerUID
  | RegisteredPolicyName
  | RegisteredMiddlewareName
  | ConfigNamespace
>;

/**
 * Plugins keyed by name, e.g. `strapi.plugins`. With strict types enabled, a registered plugin resolves
 * to `PluginOf<name>`, like `strapi.plugin(name)`; other names, literal or dynamic, resolve to `Plugin`.
 */
export type PluginMap = IsStrict extends false
  ? Record<string, Plugin>
  : RegisteredRecord<{ [TPlugin in RegisteredPluginName]: PluginOf<TPlugin> }, Plugin>;
