import type { PropertyPath } from 'lodash';
import type { Router, Controller, Service, Policy, Middleware, Strapi } from '.';
import type { Attribute, ContentType } from '../schema';
import type { ContentTypeSchema } from '../struct';
import type { ModuleRoutes } from './router';
import type { ControllerFor, RegisteredControllerUID } from './controller';
import type {
  MiddlewareConfigFor,
  MiddlewareFactory,
  MiddlewareHandler,
  RegisteredMiddlewareName,
} from './middleware';
import type { PolicyConfigFor, RegisteredPolicyName } from './policy';
import type { RegisteredServiceUID, ServiceFor } from './service';
import type {
  ConfigDefaultValue,
  ConfigFor,
  ConfigNamespace,
  ConfigPathLookup,
  ConfigPathSuggestion,
} from './strapi';
import type { SuggestedString } from '../utils/string';
import type {
  IsDynamicName,
  IsStrict,
  RegisteredNameSignatures,
  RegisteredRecord,
} from './strictness';

/**
 * Names of the registry entries under a module namespace, e.g. `locales` for `plugin::i18n.locales`
 * in the `plugin::i18n` namespace. A dynamic namespace has no known entries.
 */
type ModuleEntryNames<TUID, TNamespace extends string> =
  IsDynamicName<TNamespace> extends true
    ? never
    : TUID extends `${TNamespace}.${infer TName}`
      ? TName
      : never;

/**
 * The module's services keyed by name. With strict types enabled, registered names resolve to their
 * contracts; other names, literal or dynamic, resolve to `unknown`, like `strapi.services`. The map
 * is built on each read, so it is read-only with strict types: register services through the
 * registry.
 */
export type ModuleServiceMap<TNamespace extends string> = IsStrict extends false
  ? Record<string, Service>
  : Readonly<
      RegisteredRecord<
        {
          [
            TName in ModuleEntryNames<RegisteredServiceUID, TNamespace>
          ]: ServiceFor<`${TNamespace}.${TName}`>;
        },
        unknown
      >
    >;

/**
 * The module's controllers keyed by name. With strict types enabled, registered names resolve to their
 * contracts; other names, literal or dynamic, resolve to the legacy controller, like `strapi.controllers`.
 * The map is built on each read, so it is read-only with strict types.
 */
export type ModuleControllerMap<TNamespace extends string> = IsStrict extends false
  ? Record<string, Controller>
  : Readonly<
      RegisteredRecord<
        {
          [
            TName in ModuleEntryNames<RegisteredControllerUID, TNamespace>
          ]: ControllerFor<`${TNamespace}.${TName}`>;
        },
        Controller
      >
    >;

/**
 * The module's policies keyed by name. With strict types enabled, registered names resolve to a policy
 * that receives their config contract; other names resolve to the legacy policy, like `strapi.policies`.
 */
export type ModulePolicyMap<TNamespace extends string> = IsStrict extends false
  ? Record<string, Policy>
  : RegisteredRecord<
      {
        [TName in ModuleEntryNames<RegisteredPolicyName, TNamespace>]: Policy<
          PolicyConfigFor<Extract<`${TNamespace}.${TName}`, RegisteredPolicyName>>
        >;
      },
      Policy
    >;

/**
 * The module's middlewares keyed by name. With strict types enabled, registered names resolve to a
 * factory that receives their config contract; other names resolve to a handler or a factory whose
 * config is `unknown`.
 */
export type ModuleMiddlewareMap<TNamespace extends string> = IsStrict extends false
  ? Record<string, Middleware>
  : RegisteredRecord<
      {
        [TName in ModuleEntryNames<RegisteredMiddlewareName, TNamespace>]: MiddlewareFactory<
          MiddlewareConfigFor<Extract<`${TNamespace}.${TName}`, RegisteredMiddlewareName>>
        >;
      },
      MiddlewareHandler | MiddlewareFactory<unknown>
    >;

/**
 * Whether the module's `service`, `controller`, `policy` and `middleware` lookups resolve registered contracts, with
 * strict types enabled: API modules, e.g. `strapi.api(name)`. Other modules, such as `strapi.admin`,
 * keep the legacy lookups.
 */
type IsClosedModule<TNamespace extends string> = [TNamespace] extends [`api::${string}`]
  ? true
  : false;

/** Default result of a module lookup without type argument: `unknown` for closed modules. */
type ModuleLookupDefault<TNamespace extends string, TLegacy> =
  IsClosedModule<TNamespace> extends true ? unknown : TLegacy;

/** The registered contract of the entry `TName` of a module, for each kind of lookup. */
type ModuleContracts<TNamespace extends string, TName extends string> = {
  service: ServiceFor<`${TNamespace}.${TName}`>;
  controller: ControllerFor<`${TNamespace}.${TName}`>;
  policy: Policy<PolicyConfigFor<Extract<`${TNamespace}.${TName}`, RegisteredPolicyName>>>;
  middleware: MiddlewareFactory<
    MiddlewareConfigFor<Extract<`${TNamespace}.${TName}`, RegisteredMiddlewareName>>
  >;
};

/**
 * The signatures that refuse, for the registered names of a closed module, a type argument that
 * does not extend the registered contract (see {@link RegisteredNameSignatures}). Other modules keep
 * the type argument for every name.
 */
type ModuleRegisteredNameSignatures<
  TUID,
  TNamespace extends string,
  TKind extends keyof ModuleContracts<string, string>,
> =
  IsClosedModule<TNamespace> extends true
    ? RegisteredNameSignatures<
        {
          [TName in Extract<ModuleEntryNames<TUID, TNamespace>, string>]: ModuleContracts<
            TNamespace,
            TName
          >[TKind];
        },
        `${TNamespace}.`
      >
    : unknown;

/** A name accepted by a module lookup. Registered names of the module are listed for completion. */
type ModuleLookupName<TUID, TNamespace extends string> = SuggestedString<
  ModuleEntryNames<TUID, TNamespace>
>;

/**
 * Return type of a closed module lookup: `T` when the name kept its wide default, which happens when
 * the caller passes an explicit type argument or a dynamic name, `TRegistered` for a registered
 * name, and `T` otherwise. `T` is not inferred from a type annotation, as in `strapi.service(uid)`.
 */
type ClosedModuleLookup<TUID, TNamespace extends string, TName, T, TRegistered> =
  ModuleLookupName<TUID, TNamespace> extends TName
    ? NoInfer<T>
    : TName extends ModuleEntryNames<TUID, TNamespace>
      ? TRegistered
      : NoInfer<T>;

/** Return type of `module.service<T>(name)`: `T` unless the module is closed. */
type ModuleServiceLookup<TNamespace extends string, TName, T> =
  IsClosedModule<TNamespace> extends false
    ? T
    : ClosedModuleLookup<
        RegisteredServiceUID,
        TNamespace,
        TName,
        T,
        ServiceFor<`${TNamespace}.${TName & string}`>
      >;

/** Return type of `module.controller<T>(name)`: `T` unless the module is closed. */
type ModuleControllerLookup<TNamespace extends string, TName, T> =
  IsClosedModule<TNamespace> extends false
    ? T
    : ClosedModuleLookup<
        RegisteredControllerUID,
        TNamespace,
        TName,
        T,
        ControllerFor<`${TNamespace}.${TName & string}`>
      >;

/**
 * Return type of `module.policy<T>(name)`: `T` unless the module is closed. A registered name resolves
 * to a policy that receives its config contract, like the `policies` map.
 */
type ModulePolicyLookup<TNamespace extends string, TName, T> =
  IsClosedModule<TNamespace> extends false
    ? T
    : ClosedModuleLookup<
        RegisteredPolicyName,
        TNamespace,
        TName,
        T,
        Policy<PolicyConfigFor<Extract<`${TNamespace}.${TName & string}`, RegisteredPolicyName>>>
      >;

/**
 * Return type of `module.middleware<T>(name)`: `T` unless the module is closed. A registered name
 * resolves to a factory that receives its config contract, like the `middlewares` map.
 */
type ModuleMiddlewareLookup<TNamespace extends string, TName, T> =
  IsClosedModule<TNamespace> extends false
    ? T
    : ClosedModuleLookup<
        RegisteredMiddlewareName,
        TNamespace,
        TName,
        T,
        MiddlewareFactory<
          MiddlewareConfigFor<Extract<`${TNamespace}.${TName & string}`, RegisteredMiddlewareName>>
        >
      >;

/**
 * Module lookups without strict mode: develop's signatures, so mocks and `@ts-expect-error` lines
 * written for develop keep compiling. Develop has no `policy` or `middleware` lookup, so object
 * literals typed `Core.Module` need none.
 */
type LegacyModuleLookups = {
  controller<T extends Controller>(name: string): T;
  service<T extends Service>(name: string): T;
};

/**
 * Module lookups with strict mode: registered names of API modules resolve to their contracts, and
 * refuse a type argument. Other modules return the type argument, or the legacy type without one.
 */
type StrictModuleLookups<TNamespace extends string> = {
  /**
   * Resolves the registered contract of the controller `name` in an API module, `unknown` for a
   * name without one. A type argument (`controller<MyController>(name)`) on a name without a
   * registered contract is returned as is. On a registered name, it must extend the registered
   * contract, and is then returned as is; otherwise the result is
   * `Core.TypeArgumentOnRegisteredName`, which fails where it is used. Other modules return the
   * type argument, or the legacy `Controller`. Registered controller names of the module are listed
   * for completion.
   */
  controller: ModuleRegisteredNameSignatures<RegisteredControllerUID, TNamespace, 'controller'> & {
    <
      T extends ModuleLookupDefault<TNamespace, Controller> = ModuleLookupDefault<
        TNamespace,
        Controller
      >,
      TName extends ModuleLookupName<RegisteredControllerUID, TNamespace> = ModuleLookupName<
        RegisteredControllerUID,
        TNamespace
      >,
    >(
      name: TName
    ): ModuleControllerLookup<TNamespace, TName, T>;
  };
  /**
   * Resolves the registered contract of the service `name` in an API module, `unknown` for a name
   * without one. A type argument (`service<MyService>(name)`) on a name without a registered
   * contract is returned as is. On a registered name, it must extend the registered contract, and
   * is then returned as is; otherwise the result is `Core.TypeArgumentOnRegisteredName`, which
   * fails where it is used. Other modules return the type argument, or the legacy `Service`.
   * Registered service names of the module are listed for completion.
   */
  service: ModuleRegisteredNameSignatures<RegisteredServiceUID, TNamespace, 'service'> & {
    <
      T extends ModuleLookupDefault<TNamespace, Service> = ModuleLookupDefault<TNamespace, Service>,
      TName extends ModuleLookupName<RegisteredServiceUID, TNamespace> = ModuleLookupName<
        RegisteredServiceUID,
        TNamespace
      >,
    >(
      name: TName
    ): ModuleServiceLookup<TNamespace, TName, T>;
  };
  /**
   * Resolves the registered policy of the relative name `name`, i.e. `<namespace>.<name>` as at
   * runtime, which receives its config contract, in an API module, `unknown` for a name without
   * one. A type argument (`policy<MyPolicy>(name)`) on a name without a registered contract is
   * returned as is. On a registered name, it must extend the registered contract, and is then
   * returned as is; otherwise the result is `Core.TypeArgumentOnRegisteredName`, which fails where
   * it is used. Other modules return the type argument, or the legacy `Policy`. Registered policy
   * names of the module are listed for completion.
   */
  policy: ModuleRegisteredNameSignatures<RegisteredPolicyName, TNamespace, 'policy'> & {
    <
      // Any policy, whatever its config, for legacy lookups, as in `strapi.policy`.
      T extends ModuleLookupDefault<TNamespace, Policy<never>> = ModuleLookupDefault<
        TNamespace,
        Policy
      >,
      TName extends ModuleLookupName<RegisteredPolicyName, TNamespace> = ModuleLookupName<
        RegisteredPolicyName,
        TNamespace
      >,
    >(
      name: TName
    ): ModulePolicyLookup<TNamespace, TName, T>;
  };
  /**
   * Resolves the registered middleware of the relative name `name`, i.e. `<namespace>.<name>` as at
   * runtime, a factory that receives its config contract, in an API module, `unknown` for a name
   * without one. A type argument (`middleware<MyFactory>(name)`) on a name without a registered
   * contract is returned as is. On a registered name, it must extend the registered contract, and
   * is then returned as is; otherwise the result is `Core.TypeArgumentOnRegisteredName`, which
   * fails where it is used. Other modules return the type argument, or the legacy `Middleware`.
   * Registered middleware names of the module are listed for completion.
   */
  middleware: ModuleRegisteredNameSignatures<RegisteredMiddlewareName, TNamespace, 'middleware'> & {
    <
      T extends ModuleLookupDefault<TNamespace, Middleware> = ModuleLookupDefault<
        TNamespace,
        Middleware
      >,
      TName extends ModuleLookupName<RegisteredMiddlewareName, TNamespace> = ModuleLookupName<
        RegisteredMiddlewareName,
        TNamespace
      >,
    >(
      name: TName
    ): ModuleMiddlewareLookup<TNamespace, TName, T>;
  };
};

type ModuleLookups<TNamespace extends string> = IsStrict extends false
  ? LegacyModuleLookups
  : StrictModuleLookups<TNamespace>;

/** The module's registered config namespace, e.g. `api::article`, or `never` without a contract. */
type ModuleConfigNamespace<TNamespace extends string> =
  IsDynamicName<TNamespace> extends true ? never : Extract<TNamespace, ConfigNamespace>;

/** Top-level keys of the module's registered config contract, listed for completion. */
type ModuleConfigKey<TNamespace extends string> = [ModuleConfigNamespace<TNamespace>] extends [
  never,
]
  ? never
  : keyof ConfigFor<ModuleConfigNamespace<TNamespace>> & string;

/** Any module config key. Top-level keys of the registered contract are listed for completion. */
type ModuleConfigPath<TNamespace extends string> =
  SuggestedString<ModuleConfigKey<TNamespace>> | Exclude<PropertyPath, string>;

/** Completion candidates for a partially typed dotted path of the module's config contract. */
type ModuleConfigPathSuggestion<TNamespace extends string, TKey> = [
  ModuleConfigNamespace<TNamespace>,
] extends [never]
  ? never
  : ConfigPathSuggestion<ConfigFor<ModuleConfigNamespace<TNamespace>>, TKey>;

/** The registered value when `TKey` is a key or dotted path of the module's config contract, `T` otherwise. */
type ModuleConfigLookup<TNamespace extends string, TKey, T, TDefault = undefined> = [
  ModuleConfigNamespace<TNamespace>,
] extends [never]
  ? T
  : ModuleConfigPath<TNamespace> extends TKey
    ? T
    : TKey extends string
      ? ConfigPathLookup<ModuleConfigNamespace<TNamespace>, TKey, T, TDefault>
      : T;

/** Any key when the module has no registered config contract, `never` otherwise. */
type LegacyModuleConfigPath<TNamespace extends string> = [
  ModuleConfigNamespace<TNamespace>,
] extends [never]
  ? PropertyPath
  : never;

type LegacyModuleConfigGetter = {
  config<T = unknown>(key: PropertyPath, defaultVal?: T): T; // TODO: this mirrors ConfigProvider.get, we should use it directly
};

/** `config` with strict mode, like a plugin's `config`. */
type StrictModuleConfigGetter<TNamespace extends string> = {
  /** Reads the config of a module without a registered contract, as without strict mode. */
  config<T = unknown>(key: LegacyModuleConfigPath<TNamespace>, defaultVal?: T): NoInfer<T>;
  /**
   * Reads a key or dotted path of the module config, registered under the module namespace (e.g.
   * `AppConfigs['api::article']`). A registered contract resolves the value type; otherwise the
   * result is `unknown`, or the explicit type argument (`config<number>('limit')`).
   * Editors list its top-level keys, then the keys under the path being typed.
   *
   * A defined default replaces `undefined` in the result; `null` values are preserved.
   */
  config<
    T = unknown,
    TKey extends ModuleConfigPath<TNamespace> = ModuleConfigPath<TNamespace>,
    TArgs extends [] | [ConfigDefaultValue] =
      [] | [ModuleConfigLookup<TNamespace, TKey, T> | undefined],
  >(
    key: TKey | ModuleConfigPathSuggestion<TNamespace, TKey>,
    ...args: TArgs & ([] | [defaultVal: ModuleConfigLookup<TNamespace, TKey, T> | undefined])
  ): ModuleConfigLookup<TNamespace, TKey, NoInfer<T>, NoInfer<TArgs[0]>>;
};

type ModuleConfigGetter<TNamespace extends string> = IsStrict extends false
  ? LegacyModuleConfigGetter
  : StrictModuleConfigGetter<TNamespace>;

/** Develop's lifecycles and content types of a module, without strict mode. */
type LegacyLoadedModuleMembers = {
  bootstrap: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  destroy: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  register: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  routes: Record<string, Router>;
  contentTypes: Record<string, { schema: ContentType }>;
};

/**
 * The members of a module `@strapi/core` built from its declaration (`strapi.plugin(name)`,
 * `strapi.api(name)`), with strict mode. Its lifecycles are not part of it: Strapi calls them,
 * once.
 */
type StrictLoadedModuleMembers = {
  /**
   * The routers as the module declared them until Strapi registers the routes, in the bootstrap
   * phase; the routers built from them after. Read them with `routesOf` (`@strapi/utils`).
   */
  routes: ModuleRoutes;
  /**
   * The schemas of the module's content types, keyed by name, e.g. `locale` for
   * `plugin::i18n.locale`. Built on each read, so read-only: register content types through the
   * registry.
   */
  readonly contentTypes: Readonly<Record<string, ContentTypeSchema>>;
  /** The schema of the module's content type `name`, i.e. `<namespace>.<name>`. */
  contentType(name: string): ContentTypeSchema;
};

/**
 * A loaded module of the namespace `TNamespace`, its runtime namespace, e.g. `plugin::i18n` or
 * `api::article`: with strict types enabled, a literal namespace types the `services`,
 * `controllers`, `policies` and `middlewares` maps from the registries, the `service`, `controller`,
 * `policy` and `middleware` lookups of API modules, and `config` from the config registries.
 */
export type ModuleOf<TNamespace extends string> = IsStrict extends false
  ? LegacyModuleOf<TNamespace>
  : StrictModuleOf<TNamespace>;

/** A loaded module without strict mode: develop's members. */
interface LegacyModuleOf<TNamespace extends string>
  extends ModuleLookups<TNamespace>, ModuleConfigGetter<TNamespace>, LegacyLoadedModuleMembers {
  controllers: ModuleControllerMap<TNamespace>;
  services: ModuleServiceMap<TNamespace>;
  policies: ModulePolicyMap<TNamespace>;
  middlewares: ModuleMiddlewareMap<TNamespace>;
}

/**
 * A loaded module with strict mode. `@strapi/core` builds its maps on each read, through getters
 * without setter (`domain/module`), so they are read-only.
 */
interface StrictModuleOf<TNamespace extends string>
  extends ModuleLookups<TNamespace>, ModuleConfigGetter<TNamespace>, StrictLoadedModuleMembers {
  readonly controllers: ModuleControllerMap<TNamespace>;
  readonly services: ModuleServiceMap<TNamespace>;
  readonly policies: ModulePolicyMap<TNamespace>;
  readonly middlewares: ModuleMiddlewareMap<TNamespace>;
}

/**
 * A loaded module of any namespace, e.g. `strapi.admin`. Not generic, so it prints `Module` as on
 * develop; `ModuleOf<namespace>` types a module from the registries.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-interface -- a non-generic interface prints `Module`
export interface Module extends ModuleOf<string> {}

/**
 * The admin module, `strapi.admin`, with strict types enabled. `strapi.admin` is the declaration
 * that `@strapi/admin/strapi-server` exports, not a module built by `@strapi/core`: `@strapi/core`
 * registers its entries under `admin::` and calls its lifecycles with `{ strapi }`. It has no
 * lookups and its `config` is the declared config object.
 */
export interface AdminModule {
  bootstrap: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  destroy: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  register: ({ strapi }: { strapi: Strapi }) => void | Promise<void>;
  config: Record<string, unknown>;
  routes: Record<string, Router>;
  /**
   * The raw admin service entries, such as the `homepage` and `debug-dump` factories, not the
   * instances registered under `admin::`, so their values are `unknown`. Use
   * `strapi.service('admin::<name>')` for typed access.
   */
  services: Record<string, unknown>;
  controllers: Record<string, Controller>;
  policies: Record<string, Policy>;
  middlewares: Record<string, MiddlewareHandler | MiddlewareFactory<unknown>>;
  /**
   * The declared content types: `@strapi/core` registers their schemas under `admin::`. Use
   * `strapi.contentType('admin::<name>')` for the registered schema.
   */
  contentTypes: Record<string, { schema: DeclaredContentTypeSchema }>;
}

/**
 * A content type schema as a package declares it, before `@strapi/core` registers it: no `uid`,
 * `modelType` or `modelName`, and none of the attributes the registry adds, such as `createdAt`.
 */
type DeclaredContentTypeSchema = Omit<
  ContentTypeSchema,
  'uid' | 'modelType' | 'modelName' | 'globalId' | 'kind' | 'attributes'
> & {
  kind?: ContentTypeSchema['kind'];
  globalId?: string;
  attributes: Record<string, Attribute.AnyAttribute>;
};

/** The API name of an `api::<api>.<name>` UID. */
type ApiNameOf<TUID> = TUID extends `api::${infer TApi}.${string}` ? TApi : never;

/** APIs with at least one registered service, controller, policy or middleware contract. */
export type RegisteredApiName = ApiNameOf<
  RegisteredServiceUID | RegisteredControllerUID | RegisteredPolicyName | RegisteredMiddlewareName
>;

/**
 * APIs keyed by name, e.g. `strapi.apis`. With strict types enabled, a registered API resolves to
 * `ModuleOf<'api::<name>'>`, like `strapi.api(name)`; other names, literal or dynamic, resolve to `Module`.
 */
export type ApiMap = IsStrict extends false
  ? Record<string, Module>
  : RegisteredRecord<{ [TApi in RegisteredApiName]: ModuleOf<`api::${TApi}`> }, Module>;
