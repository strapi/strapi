import type { Logger } from '@strapi/logger';
import type { Database } from '@strapi/database';

import type { PropertyPath } from 'lodash';
import type * as Core from '.';
import type * as Modules from '../modules';
import type * as Schema from '../schema';

import type * as UID from '../uid';

import type {
  Container,
  ContainerLookup,
  ContainerLookupName,
  ContainerResolver,
} from './container';
import type {
  ControllerLookup,
  ControllerLookupName,
  ControllerMap,
  RegisteredControllerUID,
} from './controller';
import type {
  MiddlewareLookup,
  MiddlewareLookupName,
  MiddlewareMap,
  RegisteredMiddlewareName,
} from './middleware';
import type { HookLookup, HookLookupName, HookMap } from './hook';
import type { ApiMap, RegisteredApiName } from './module';
import type { PluginMap, RegisteredPluginName } from './plugin';
import type { PolicyLookup, PolicyLookupName, PolicyMap, RegisteredPolicyName } from './policy';
import type { RegisteredServiceUID, ServiceLookup, ServiceLookupName, ServiceMap } from './service';
import type { SuggestedString } from '../utils/string';
import type { IsStrict, RegisteredNameSignatures } from './strictness';

/**
 * Root lookups without strict mode: develop's signatures, verbatim, so mocks such as
 * `app.service = () => ({})` keep compiling and explicit type arguments stay rejected. Registered
 * names are listed for completion only with strict types.
 */
type LegacyLookups = {
  service(uid: UID.Service): Core.Service;
  controller(uid: UID.Controller): Core.Controller;
  policy(name: string): Core.Policy;
  middleware(name: string): Core.MiddlewareFactory;
  plugin(name: string): Core.Plugin;
  hook(name: string): any;
  api(name: string): Core.Module;
};

/** Root lookups with strict mode: registered names resolve to their contracts. */
type StrictLookups = {
  /**
   * Resolves the registered contract of `uid`, `unknown` for a UID without one. A type argument
   * (`service<MyService>(uid)`) on a UID without a registered contract is returned as is. On a
   * registered UID, it must extend the registered contract, and is then returned as is; otherwise
   * the result is `Core.TypeArgumentOnRegisteredName`, which fails where it is used.
   */
  service: RegisteredNameSignatures<{ [TUID in RegisteredServiceUID]: Core.ServiceFor<TUID> }> & {
    <T = unknown, TUID extends ServiceLookupName = ServiceLookupName>(
      uid: TUID
    ): ServiceLookup<TUID, NoInfer<T>>;
  };
  /**
   * Resolves the registered contract of `uid`, `unknown` for a UID without one. A type argument
   * (`controller<MyController>(uid)`) on a UID without a registered contract is returned as is. On
   * a registered UID, it must extend the registered contract, and is then returned as is; otherwise
   * the result is `Core.TypeArgumentOnRegisteredName`, which fails where it is used.
   */
  controller: RegisteredNameSignatures<{
    [TUID in RegisteredControllerUID]: Core.ControllerFor<TUID>;
  }> & {
    <T = unknown, TUID extends ControllerLookupName = ControllerLookupName>(
      uid: TUID
    ): ControllerLookup<TUID, NoInfer<T>>;
  };
  /**
   * Resolves the registered policy of the full name `name`, which receives its config contract,
   * `unknown` for a name without one. A type argument (`policy<MyPolicy>(name)`) on a name without
   * a registered contract is returned as is. On a registered name, it must extend the registered
   * contract, and is then returned as is; otherwise the result is
   * `Core.TypeArgumentOnRegisteredName`, which fails where it is used. Registered names are listed
   * for completion.
   */
  policy: RegisteredNameSignatures<{
    [TName in RegisteredPolicyName]: Core.Policy<Core.PolicyConfigFor<TName>>;
  }> & {
    <T = unknown, TName extends PolicyLookupName = PolicyLookupName>(
      name: TName
    ): PolicyLookup<TName, NoInfer<T>>;
  };
  /**
   * Resolves the registered middleware of the full name `name`, a factory that receives its config
   * contract, `unknown` for a name without one. A type argument (`middleware<MyFactory>(name)`) on
   * a name without a registered contract is returned as is. On a registered name, it must extend
   * the registered contract, and is then returned as is; otherwise the result is
   * `Core.TypeArgumentOnRegisteredName`, which fails where it is used. Registered names are listed
   * for completion.
   */
  middleware: RegisteredNameSignatures<{
    [TName in RegisteredMiddlewareName]: Core.MiddlewareFactory<Core.MiddlewareConfigFor<TName>>;
  }> & {
    <T = unknown, TName extends MiddlewareLookupName = MiddlewareLookupName>(
      name: TName
    ): MiddlewareLookup<TName, NoInfer<T>>;
  };
  /** Plugins with registered contracts are listed for completion. */
  plugin<TName extends SuggestedString<RegisteredPluginName>>(name: TName): Core.PluginOf<TName>;
  /** APIs with registered contracts are listed for completion. */
  api<TName extends SuggestedString<RegisteredApiName>>(
    name: TName
  ): Core.ModuleOf<`api::${TName}`>;
  /**
   * Resolves the registered contract of the hook `name`, whose handlers receive the context its caller
   * passes. An unregistered name resolves to `unknown`: the runtime returns `undefined` when no hook is
   * set under it. An explicit type argument (`hook<MyHook>(name)`) wins over the registries, including
   * for unregistered names. Registered names are listed for completion.
   */
  hook<T = unknown, TName extends HookLookupName = HookLookupName>(
    name: TName
  ): HookLookup<TName, NoInfer<T>>;
};

type Lookups = IsStrict extends false ? LegacyLookups : StrictLookups;

/**
 * The container with strict types: registered names (`Strapi.Registries.ContainerEntries`) resolve
 * to their values, e.g. `get('hooks')` to the hooks registry, whose `set` and `extend` keep the
 * registered hook contracts.
 */
type StrictContainer = Omit<Container, 'get' | 'add'> & {
  /**
   * Resolves the registered value of `name`. An unregistered name resolves to `unknown`: the runtime
   * throws when nothing is added under it. An explicit type argument (`get<MyValue>(name)`) wins over
   * the registry, including for unregistered names. Registered names are listed for completion.
   */
  get<T = unknown, TName extends ContainerLookupName = ContainerLookupName>(
    name: TName,
    args?: unknown
  ): ContainerLookup<TName, NoInfer<T>>;
  /**
   * Adds `name`, which `get` then resolves: a function resolver is called once, with the container
   * and the `args` of the first `get`. Throws when the name is already added. Registered names are
   * listed for completion, and their resolver is checked against the registered value (see
   * {@link ContainerResolver}). An unregistered or dynamic name takes any resolver.
   */
  add<TName extends ContainerLookupName>(
    name: TName,
    resolver: NoInfer<ContainerResolver<TName>>
  ): StrictContainer;
};

type StrapiContainer = IsStrict extends false ? Container : StrictContainer;

/**
 * License feature reads with strict types: a literal name must be a feature of the inventory, and
 * `get` returns the feature with the options of its inventory entry. A name known only at runtime
 * is accepted. `list` lists each feature as `{ name, options? }`, like the retained license features.
 */
type StrictLicenseFeatureReads = {
  isEnabled: <TName extends Core.LicenseFeatureLookupName>(
    feature: Core.LicenseFeatureLookup<TName>
  ) => boolean;
  list: () => { name: string; options?: Record<string, unknown>; [key: string]: unknown }[];
  get: <TName extends Core.LicenseFeatureLookupName>(
    feature: Core.LicenseFeatureLookup<TName>
  ) => Core.LicenseFeatureEntry<TName> | undefined;
};

/** The limits a license feature enforces, as a feature module registers them. */
type LicenseEntitlementInput = {
  feature: string;
  limits: Array<{
    key: string;
    unit?: 'days' | 'count';
    // Handed the feature as the license lists it (live, or a lapsed license's retained
    // snapshot); returns the limit the feature enforces.
    get: (
      feature?: string | { name: string; options?: Record<string, unknown>; [key: string]: unknown }
    ) => unknown;
  }>;
};

/**
 * Develop's license entitlement signatures, which the strict entitlements extend. Without strict
 * types, `Strapi.ee.entitlements` writes them inline so they print as on develop.
 */
type LegacyLicenseEntitlements = {
  register: (input: LicenseEntitlementInput) => void;
  list: () => Array<{
    feature: string;
    limits: Array<{ key: string; unit?: 'days' | 'count'; value: number | null }>;
  }>;
  listRetained: () => Array<{
    feature: string;
    limits: Array<{ key: string; unit?: 'days' | 'count'; value: number | null }>;
  }>;
};

/** License entitlements with strict types: a literal feature name is a feature of the inventory. */
type StrictLicenseEntitlements = Omit<LegacyLicenseEntitlements, 'register'> & {
  register: <TName extends Core.LicenseFeatureLookupName>(
    input: Omit<LicenseEntitlementInput, 'feature'> & { feature: Core.LicenseFeatureLookup<TName> }
  ) => void;
};

export interface Strapi extends StrapiContainer, Lookups {
  /**
   * The HTTP server. With strict types enabled, `router`, `listRoutes()` and the APIs use the router
   * types of `Modules.Server`; without strict types they keep `@types/koa__router`.
   */
  server: IsStrict extends false ? Modules.Server.Server : Modules.Server.StrictServer;
  log: Logger;
  fs: StrapiFS;
  /**
   * The event hub. With strict types enabled, emits of registered names take their registered payload
   * and listeners receive it; other names keep the types they have without strict types.
   */
  eventHub: IsStrict extends false ? Modules.EventHub.EventHub : Modules.EventHub.StrictEventHub;
  startupLogger: StartupLogger;
  cron: Modules.Cron.CronService;
  /**
   * The core store. With strict types enabled, registered keys read their value or `null` and
   * writes take their value; other keys keep the types they have without strict types.
   */
  store: IsStrict extends false ? Modules.CoreStore.CoreStore : Modules.CoreStore.StrictCoreStore;
  /**
   * @deprecated Use the Document Service (`strapi.documents`) instead. Will be removed in the next major version.
   */
  entityValidator: Modules.EntityValidator.EntityValidator;
  /**
   * @deprecated Use the Document Service (`strapi.documents`) instead. Will be removed in the next major version.
   * @see {@link https://docs.strapi.io/dev-docs/api/document-service} Document Service API
   */
  entityService: Modules.EntityService.EntityService;
  /**
   * The Document Service is the primary API to interact with content in Strapi v5+.
   * It replaces the deprecated `entityService` and provides full support for Draft & Publish and internationalization.
   *
   * @see {@link https://docs.strapi.io/dev-docs/api/document-service} Document Service API
   */
  documents: Modules.Documents.Service;
  localization: Modules.Localization.Service;
  telemetry: Modules.Metrics.TelemetryService;
  requestContext: Modules.RequestContext.RequestContext;
  customFields: Modules.CustomFields.CustomFields;
  fetch: Modules.Fetch.Fetch;
  dirs: StrapiDirectories;
  /** The admin module. With strict types enabled, see {@link Core.AdminModule}. */
  admin: IsStrict extends false ? Core.Module : Core.AdminModule;
  isLoaded: boolean;
  db: IsStrict extends false ? Database : Modules.Lifecycles.StrictDatabase;
  /**
   * The application's `src/index` module, not the Koa application (`server.app`): its `register`,
   * `bootstrap` and `destroy` lifecycles, any other key failing validation at startup. Set by the
   * first provider of `register`, before any plugin or application lifecycle runs. `undefined`
   * before loading, when the application has no `src` directory, no `src/index` file or no default
   * export in it, and after `destroy`. Values assigned to it after loading are not typed: keep
   * application state in a service. Without strict types it stays `any`, as on develop
   * (`app-module.test.ts` pins it).
   */
  app: IsStrict extends false ? any : AppModule | undefined;
  EE?: boolean;
  ai: Modules.AI.AiNamespace;
  ee: {
    seats: number | null | undefined;
    type: string | null | undefined;
    expireAt?: string | null | undefined;
    isEE: boolean;
    isTrial: boolean;
    subscriptionId?: string | null | undefined;
    planPriceId?: string | null | undefined;
    licenseStatus: 'none' | 'active' | 'expired' | 'unknown';
    // ISO date string from the license registry (a timestamp is also accepted)
    renewalDate: string | number | null;
    planFeatureCatalog: string[];
    retainedLicense: {
      features?: Array<
        { name: string; options?: Record<string, unknown>; [key: string]: unknown } | string
      >;
      expireAt?: string;
      seats?: number;
      type?: string;
      isTrial?: boolean;
      subscriptionId?: string;
      planPriceId?: string;
      renewalDate?: string | number;
    } | null;
    getTrialEndDate: ({
      strapi,
    }: {
      strapi: Core.Strapi;
    }) => Promise<{ trialEndsAt: string } | null>;
    /** Active admin users across all instances, or `null` when missing or older than 48 hours. */
    getAdminUsersAcrossInstances: ({ strapi }: { strapi: Core.Strapi }) => Promise<{
      activeUsers: number;
      contractedUsers: number | null;
      updatedAt: string;
    } | null>;
    // Without strict types, develop's shapes are written inline so they print as on develop.
    features: IsStrict extends false
      ? {
          isEnabled: (feature: string) => boolean;
          list: () => { name: string; [key: string]: any }[];
          get: (feature: string) => string | { name: string; [key: string]: any } | undefined;
        }
      : StrictLicenseFeatureReads;
    entitlements: IsStrict extends false
      ? {
          register: (input: {
            feature: string;
            limits: Array<{
              key: string;
              unit?: 'days' | 'count';
              // Handed the feature as the license lists it (live, or a lapsed license's retained
              // snapshot); returns the limit the feature enforces.
              get: (
                feature?:
                  | string
                  | { name: string; options?: Record<string, unknown>; [key: string]: unknown }
              ) => unknown;
            }>;
          }) => void;
          list: () => Array<{
            feature: string;
            limits: Array<{ key: string; unit?: 'days' | 'count'; value: number | null }>;
          }>;
          listRetained: () => Array<{
            feature: string;
            limits: Array<{ key: string; unit?: 'days' | 'count'; value: number | null }>;
          }>;
        }
      : StrictLicenseEntitlements;
  };
  features: Modules.Features.FeaturesService;
  components: Schema.Components;
  reload: Reloader;
  config: ConfigProvider;
  /**
   * Services keyed by UID. With strict types enabled, registered UIDs resolve to their contracts;
   * other keys keep the legacy service. Built on each read, so read-only with strict types.
   */
  services: ServiceMap;
  /**
   * Controllers keyed by UID. With strict types enabled, registered UIDs resolve to their contracts;
   * other keys keep the legacy controller. Built on each read, so read-only with strict types.
   */
  controllers: ControllerMap;
  /**
   * Content-type schemas keyed by UID. Built on each read, so read-only with strict types: register
   * content types through the registry.
   */
  contentTypes: IsStrict extends false ? Schema.ContentTypes : Readonly<Schema.ContentTypes>;
  contentType<TContentTypeUID extends UID.ContentType>(
    name: TContentTypeUID
  ): Schema.ContentType<TContentTypeUID>;
  /**
   * Policies keyed by UID. With strict types enabled, registered UIDs receive their config contract;
   * other keys keep the legacy policy. Built on each read, so read-only with strict types.
   */
  policies: PolicyMap;
  /**
   * Middlewares keyed by UID. With strict types enabled, registered UIDs receive their config
   * contract; other keys keep the legacy factory. Built on each read, so read-only with strict
   * types.
   */
  middlewares: MiddlewareMap;
  /**
   * Plugins keyed by name. With strict types enabled, a plugin with registered contracts resolves to
   * `PluginOf<name>`, like `plugin(name)`; other names keep the legacy plugin.
   */
  plugins: PluginMap;
  /**
   * Hooks keyed by UID. With strict types enabled, registered UIDs resolve to their contracts; other
   * keys resolve to `unknown`. Built on each read, so read-only with strict types.
   */
  hooks: HookMap;
  /**
   * APIs keyed by name. With strict types enabled, an API with registered contracts resolves to
   * `ModuleOf<'api::<name>'>`, like `api(name)`; other names keep the legacy module.
   */
  apis: ApiMap;
  auth: Modules.Auth.AuthenticationService;
  /** Content API: permissions, route map, sanitize/validate, and registration of extra query/input params (see addQueryParams, addInputParams). */
  contentAPI: Modules.ContentAPI.ContentApi;
  /**
   * Per-application store of named Zod schemas built for content-API route validation.
   *
   * @internal Not a plugin API. Content-API validation writes during schema construction;
   * OpenAPI generation reads the same instance-owned store.
   */
  contentAPISchemaRegistry: Core.ContentAPISchemaRegistry;
  sanitizers: Modules.Sanitizers.SanitizersRegistry;
  validators: Modules.Validators.ValidatorsRegistry;
  sessionManager: Modules.SessionManager.SessionManagerService;
  load(): Promise<Strapi>;
  start(): Promise<Strapi>;
  destroy(): Promise<void>;
  sendStartupTelemetry(): void;
  // Keep this shape in sync with `detectCustomizations` in
  // @strapi/core (packages/core/core/src/utils/detect-customizations.ts).
  getCustomizations: () => {
    apis: Array<{
      uid: string;
      customController: boolean;
      customService: boolean;
      customRoutes: boolean;
    }>;
    // Every registered controller (api::, plugin::, admin::)
    controllers: Array<{ uid: string; custom: boolean }>;
    // Plugins overridden through src/extensions
    extendedPlugins: string[];
    // customControllers spans every namespace; the other two are per api
    counts: { customControllers: number; customServices: number; customRoutes: number };
    srcIndex: {
      present: boolean;
      registerDefined: boolean;
      registerNonEmpty: boolean;
      bootstrapDefined: boolean;
      bootstrapNonEmpty: boolean;
      destroyDefined: boolean;
      destroyNonEmpty: boolean;
      beyondTemplate: boolean;
    };
  };
  openAdmin({ isInitialized }: { isInitialized: boolean }): void;
  postListen(): Promise<void>;
  listen(): Promise<void>;
  stopWithError(err: unknown, customMessage?: string): never;
  stop(exitCode?: number): never;
  register(): Promise<Strapi>;
  bootstrap(): Promise<Strapi>;
  runPluginsLifecycles(lifecycleName: 'register' | 'bootstrap' | 'destroy'): Promise<void>;
  runUserLifecycles(lifecycleName: 'register' | 'bootstrap' | 'destroy'): Promise<void>;
  getModel<TSchemaUID extends UID.Schema>(
    uid: TSchemaUID
  ): TSchemaUID extends UID.ContentType
    ? Schema.ContentType<TSchemaUID>
    : TSchemaUID extends UID.Component
      ? Schema.Component<TSchemaUID>
      : never;
  /**
   * @deprecated Use {@link Database.query | strapi.db.query} instead, or the Document Service (`strapi.documents`) for most content operations. Will be removed in the next major version.
   */
  query(uid: UID.Schema): ReturnType<Database['query']>;
}

/**
 * A lifecycle of the application's `src/index` module. Strapi calls it detached from the module,
 * so `this` is `void`: `this.*` inside a lifecycle is a type error.
 */
export type AppLifecycle = (
  this: void,
  { strapi }: { strapi: Strapi }
) => Promise<unknown> | unknown;

/** The application's `src/index` module, as `loaders/src-index.ts` in `@strapi/core` validates it. */
export interface AppModule {
  register?: AppLifecycle;
  bootstrap?: AppLifecycle;
  destroy?: AppLifecycle;
}

export interface Reloader {
  isReloading: boolean;
  isWatching: boolean;
  /**
   * Turns file watching back on without skipping the next reload.
   * Setting `isWatching` from `false` to `true` skips the next `reload()` call instead.
   * The file watcher of `strapi develop` then records the files it watches: it reads them in the
   * next few milliseconds, not during this call. From then on, a file event restarts the server
   * only when the file differs from that record.
   */
  resumeWatching(): void;
  /**
   * Calls `listener` each time `resumeWatching()` runs. The file watcher of `strapi develop` uses
   * it to record the files it watches.
   *
   * @internal Not a plugin API. Only the file watcher of `strapi develop` listens.
   */
  onResumeWatching(listener: () => void): void;
  (): void;
}

export interface StartupLogger {
  logStats(): void;
  logFirstStartupMessage(): void;
  logDefaultStartupMessage(): void;
  logStartupMessage({ isInitialized }: { isInitialized: boolean }): void;
}

export interface StrapiFS {
  writeAppFile(optPath: string | string[], data: string): Promise<void>;
  writePluginFile(plugin: string, optPath: string | string[], data: string): Promise<void>;
  removeAppFile(optPath: string | string[]): Promise<void>;
  appendFile(optPath: string | string[], data: string): void;
}

/** Config namespaces that have a registered contract, e.g. `'plugin::my-plugin'`. */
export type ConfigNamespace =
  keyof Strapi.Registries.AppConfigs | keyof Strapi.Registries.PackageConfigs;

/** Resolves application overrides before package defaults. */
export type ConfigFor<TNamespace extends ConfigNamespace> =
  TNamespace extends keyof Strapi.Registries.AppConfigs
    ? Strapi.Registries.AppConfigs[TNamespace]
    : TNamespace extends keyof Strapi.Registries.PackageConfigs
      ? Strapi.Registries.PackageConfigs[TNamespace]
      : never;

/** `undefined` when `TValue` can be `null` or `undefined`: lodash `get` resolves through them to `undefined`. */
type Nullish<TValue> = [Extract<TValue, null | undefined>] extends [never] ? never : undefined;

/**
 * The value at one path segment of `TValue`, or `never` when the segment does not exist.
 * A numeric segment into an array resolves to the element or `undefined`, since the element may be absent.
 */
type SegmentValue<TValue, TSegment extends string> = TSegment extends keyof TValue
  ? TValue[TSegment]
  : TValue extends readonly (infer TElement)[]
    ? TSegment extends `${number}`
      ? TElement | undefined
      : never
    : never;

/** The value at a dotted path such as `'a.b'` or `'items.0.port'` inside `TValue`, or `never` when the path does not exist. */
type PathValue<TValue, TPath extends string> = TPath extends `${infer THead}.${infer TRest}`
  ? [SegmentValue<NonNullable<TValue>, THead>] extends [never]
    ? never
    : PathValue<SegmentValue<NonNullable<TValue>, THead> | Nullish<TValue>, TRest>
  : [SegmentValue<NonNullable<TValue>, TPath>] extends [never]
    ? never
    : SegmentValue<NonNullable<TValue>, TPath> | Nullish<TValue>;

/**
 * The value at a dotted path inside a registered config contract, e.g. `'providerOptions.localServer'`.
 * Resolves to `TFallback` when the path is not part of the contract.
 */
export type ConfigPathValue<TNamespace extends ConfigNamespace, TPath extends string, TFallback> = [
  PathValue<ConfigFor<TNamespace>, TPath>,
] extends [never]
  ? TFallback
  : PathValue<ConfigFor<TNamespace>, TPath>;

/** Any config path. Registered namespaces are listed for completion. */
export type ConfigPath = SuggestedString<ConfigNamespace> | Exclude<PropertyPath, string>;

/** `'<prefix><key>'` for each key of an object value. Arrays and primitives have no suggested keys. */
type ChildPaths<TValue, TPrefix extends string> = TValue extends readonly unknown[]
  ? never
  : TValue extends object
    ? `${TPrefix}${keyof TValue & string}`
    : never;

/** The part of a dotted path before its last dot: `'a.b'` for `'a.b.c'`, `''` for `'a'`. */
type ParentPath<
  TPath extends string,
  TParent extends string = '',
> = TPath extends `${infer THead}.${infer TRest}`
  ? ParentPath<TRest, TParent extends '' ? THead : `${TParent}.${THead}`>
  : TParent;

/**
 * Completion candidates for a partially typed dotted path inside `TValue`: the keys under the
 * path's parent, e.g. `'init.debug'` for `'init.'` or `'init.de'`. Only the level being typed is
 * computed, so large contracts do not expand into every nested path.
 */
export type ConfigPathSuggestion<TValue, TPath> = TPath extends string
  ? ParentPath<TPath> extends infer TParent extends string
    ? TParent extends ''
      ? ChildPaths<NonNullable<TValue>, ''>
      : ChildPaths<NonNullable<PathValue<TValue, TParent>>, `${TParent}.`>
    : never
  : never;

/**
 * The keys a path segment may take under `TValue`: its keys when every member of `TValue` is an
 * object with known keys and no index signature, any string otherwise (`unknown`, `any`, `object`,
 * an index signature, an array, a primitive, or a union with one of them).
 */
type ClosedKeys<TValue> = unknown extends TValue ? string : ObjectKeys<NonNullable<TValue>>;

/** {@link ClosedKeys} of each member of `TValue`. */
type ObjectKeys<TValue> = [TValue] extends [never]
  ? string
  : TValue extends readonly unknown[]
    ? string
    : TValue extends object
      ? string extends keyof TValue
        ? string
        : [keyof TValue] extends [never]
          ? string
          : keyof TValue & string
      : string;

/**
 * `true` when a dotted path inside `TValue` names a key that `TValue` cannot have, e.g. `'a.typo'`
 * under `{ a: { b: number } }`. A path is followed while its segments resolve: below a value that
 * {@link ClosedKeys} leaves open, any key is accepted. An empty last segment, as in `'a.'`, is not
 * missing: editors list the keys under a path being typed only when the call accepts it.
 */
type IsMissingPath<TValue, TPath extends string> = TPath extends `${infer THead}.${infer TRest}`
  ? THead extends ClosedKeys<TValue>
    ? [SegmentValue<NonNullable<TValue>, THead>] extends [never]
      ? false
      : IsMissingPath<SegmentValue<NonNullable<TValue>, THead>, TRest>
    : true
  : TPath extends ''
    ? false
    : TPath extends ClosedKeys<TValue>
      ? false
      : true;

/**
 * `never` for a path that names a key its registered namespace cannot have (see
 * {@link IsMissingPath}), so that the argument fails against the completion candidates. `unknown`
 * otherwise. Intersected with the path, as in {@link LegacyConfigPath}.
 */
type KnownConfigPath<TPath> =
  TPath extends `${infer TNamespace extends ConfigNamespace}.${infer TKey}`
    ? IsMissingPath<ConfigFor<TNamespace>, TKey> extends true
      ? never
      : unknown
    : unknown;

/** Completion candidates for a partially typed path inside a registered namespace, e.g. `'plugin::sentry.dsn'`. */
type ConfigGetPathSuggestion<TPath> =
  TPath extends `${infer TNamespace extends ConfigNamespace}.${infer TKey}`
    ? `${TNamespace}.${ConfigPathSuggestion<ConfigFor<TNamespace>, TKey>}`
    : never;

/**
 * Resolves a config path against the registries: a registered namespace, or a dotted path inside one.
 * Array paths, unregistered namespaces, unknown paths and the unresolved default path resolve to `T`.
 */
type ConfigLookup<TPath, T, TDefault = undefined> = IsStrict extends false
  ? T
  : [ConfigNamespace] extends [never]
    ? T
    : ConfigPath extends TPath
      ? T
      : TPath extends ConfigNamespace
        ? ConfigWithDefault<ConfigFor<TPath>, TDefault>
        : TPath extends `${infer TNamespace}.${infer TKey}`
          ? TNamespace extends ConfigNamespace
            ? ConfigPathLookup<TNamespace, TKey, T, TDefault>
            : T
          : T;

/** Applies defaults only to known config paths, preserving contextual inference for other paths. */
export type ConfigPathLookup<
  TNamespace extends ConfigNamespace,
  TPath extends string,
  T,
  TDefault,
> = [ConfigPathValue<TNamespace, TPath, never>] extends [never]
  ? T
  : ConfigWithDefault<ConfigPathValue<TNamespace, TPath, never>, TDefault>;

/** Replaces an absent config value while preserving null and defined values. */
export type ConfigWithDefault<TValue, TDefault> = undefined extends TValue
  ? Exclude<TValue, undefined> | TDefault
  : TValue;

/**
 * Preserves primitive literal inference in default argument tuples without making objects readonly.
 * The remaining members keep the constraint open to every config value, including unknown and void.
 */
export type ConfigDefaultValue =
  string | number | boolean | bigint | symbol | NonNullable<unknown> | null | undefined | void;

/**
 * `never` for paths inside a registered config namespace, so that they skip the legacy `get` overload.
 * An unknown path inside a registered namespace, e.g. `'server.nope'`, also skips it, so its
 * default keeps a non-widening literal type (rare, accepted).
 */
type LegacyConfigPath<TPath> = TPath extends ConfigNamespace | `${ConfigNamespace}.${string}`
  ? never
  : unknown;

/**
 * `get` without strict mode: develop's signature, so a default infers a widening literal, e.g.
 * `let port = get('server.port', 1337)` is a `number`. A single signature keeps assigned
 * implementations checked against the generic `T`. Config paths are listed for completion only with
 * strict mode: listing them needs the path as a type parameter, which develop's signature has not.
 */
type LegacyConfigGetter = {
  get<T = unknown>(key: PropertyPath, defaultVal?: T): T;
};

/**
 * `get` with strict mode. TypeScript relates overloads with erased generics, so assigned
 * implementations such as `config.get = () => ({})` are not checked against `T` in strict mode.
 */
type StrictConfigGetter = {
  /** Reads a config value outside the registered namespaces, as without strict mode. */
  get<T = unknown, TPath extends PropertyPath = PropertyPath>(
    key: TPath & LegacyConfigPath<TPath>,
    defaultVal?: T
  ): NoInfer<T>;
  /**
   * Reads a config value. A registered namespace, or a dotted path inside one, resolves to its contract.
   * Editors list registered namespaces, then the keys under the path being typed. A path inside a
   * registered namespace that names a key its contract cannot have is an error, e.g.
   * `'server.hostt'`.
   *
   * A defined default replaces `undefined` in the result; `null` values are preserved.
   * The argument tuple tracks defaults that may be omitted; the intersection preserves legacy
   * inference from their values. `NoInfer` prevents contextual return types from supplying a default
   * that was never passed.
   *
   * `TNamespace` is never passed: editors list the registered namespaces from its constraint, which
   * the check of the path ({@link KnownConfigPath}) hides on `TPath`.
   */
  get<
    T = unknown,
    TPath extends ConfigPath = ConfigPath,
    TArgs extends [] | [ConfigDefaultValue] = [] | [ConfigLookup<TPath, T> | undefined],
    TNamespace extends ConfigNamespace = ConfigNamespace,
  >(
    key: (TPath & KnownConfigPath<TPath>) | ConfigGetPathSuggestion<TPath> | TNamespace,
    ...args: TArgs & ([] | [defaultVal: ConfigLookup<TPath, T> | undefined])
  ): ConfigLookup<TPath, NoInfer<T>, NoInfer<TArgs[0]>>;
};

type ConfigGetter = IsStrict extends false ? LegacyConfigGetter : StrictConfigGetter;

export interface ConfigProvider extends ConfigGetter {
  set(path: string, val: unknown): this;
  has(path: string): boolean;
  /**
   * The top-level config as it was when the provider was created, before plugin namespaces are set.
   * With strict types, `unknown`: read config with `get`, which a later `set` keeps up to date.
   */
  [key: string]: IsStrict extends false ? any : unknown;
}

export interface StrapiDirectories {
  static: {
    public: string;
  };
  app: {
    root: string;
    src: string;
    api: string;
    components: string;
    extensions: string;
    policies: string;
    middlewares: string;
    config: string;
    contentStructure: string;
  };
  dist: {
    root: string;
    src: string;
    api: string;
    components: string;
    extensions: string;
    policies: string;
    middlewares: string;
    config: string;
    contentStructure: string;
  };
}
