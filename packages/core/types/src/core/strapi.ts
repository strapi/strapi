import type { Database } from '@strapi/database';

import type { PropertyPath } from 'lodash';
import type { Logger } from '../modules/logger';
import type * as Core from '.';
import type * as Modules from '../modules';
import type * as Schema from '../schema';

import type * as UID from '../uid';

import type { Container } from './container';

export interface Strapi extends Container {
  server: Modules.Server.Server;
  log: Logger;
  fs: StrapiFS;
  eventHub: Modules.EventHub.EventHub;
  startupLogger: StartupLogger;
  cron: Modules.Cron.CronService;
  store: Modules.CoreStore.CoreStore;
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
  admin: Core.Module;
  isLoaded: boolean;
  db: Database;
  app: any;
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
    features: {
      isEnabled: (feature: string) => boolean;
      list: () => { name: string; [key: string]: any }[];
      get: (feature: string) => string | { name: string; [key: string]: any } | undefined;
    };
    entitlements: {
      register: (input: {
        feature: string;
        limits: Array<{
          key: string;
          unit?: 'days' | 'count';
          // Handed the feature as the license lists it (live, or a lapsed license's retained
          // snapshot); returns the limit the feature enforces.
          get: (
            feature?:
              string | { name: string; options?: Record<string, unknown>; [key: string]: unknown }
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
    };
  };
  features: Modules.Features.FeaturesService;
  components: Schema.Components;
  reload: Reloader;
  config: ConfigProvider;
  services: Record<string, Core.Service>;
  service(uid: UID.Service): Core.Service;
  controllers: Record<string, Core.Controller>;
  controller(uid: UID.Controller): Core.Controller;
  contentTypes: Schema.ContentTypes;
  contentType<TContentTypeUID extends UID.ContentType>(
    name: TContentTypeUID
  ): Schema.ContentType<TContentTypeUID>;
  policies: Record<string, Core.Policy>;
  policy(name: string): Core.Policy;
  middlewares: Record<string, Core.MiddlewareFactory>;
  middleware(name: string): Core.MiddlewareFactory;
  plugins: Record<string, Core.Plugin>;
  plugin(name: string): Core.Plugin;
  hooks: Record<string, any>;
  hook(name: string): any;
  apis: Record<string, Core.Module>;
  api(name: string): Core.Module;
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

export interface ConfigProvider {
  get<T = unknown>(key: PropertyPath, defaultVal?: T): T;
  set(path: string, val: unknown): this;
  has(path: string): boolean;
  [key: string]: any;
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
