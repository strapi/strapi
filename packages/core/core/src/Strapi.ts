import { bootstrap as bootstrapGlobalAgent } from 'global-agent';
import path from 'path';
import _ from 'lodash';
import { Logger, createLogger } from '@strapi/logger';
import { Database } from '@strapi/database';

import type { Core, Modules, UID, Schema, Struct } from '@strapi/types';

import { loadConfiguration } from './configuration';
import { warnDeprecatedServerConfig } from './configuration/server-config';

import * as factories from './factories';

import * as utils from './utils';
import { detectCustomizations } from './utils/detect-customizations';
import { Container } from './container';
import createStrapiFs from './services/fs';
import createEventHub from './services/event-hub';
import { createServer } from './services/server';
import { createReloader } from './services/reloader';

import { providers } from './providers';
import createEntityService from './services/entity-service';
import createQueryParamService from './services/query-params';

import entityValidator from './services/entity-validator';
import requestContext from './services/request-context';
import createAuth from './services/auth';
import createCustomFields from './services/custom-fields';
import createContentAPI from './services/content-api';
import getNumberOfDynamicZones from './services/utils/dynamic-zones';
import getNumberOfConditionalFields from './services/utils/conditional-fields';
import { getSchemaSnapshot } from './services/utils/schema-snapshot';
import { FeaturesService, createFeaturesService } from './services/features';
import { createDocumentService } from './services/document-service';
import { createLocalizationService } from './services/localization';
import { createContentSourceMapsService } from './services/content-source-maps';
import { warnAboutRoutesAddedAfterRouting } from './services/server/late-routes';
import { markDatabaseModelsBuilt } from './registries/database-models';

import { coreStoreModel } from './services/core-store';
import { createConfigProvider } from './services/config';

import { cleanComponentJoinTable } from './services/document-service/utils/clean-component-join-table';
import { createContentAPISchemaRegistry } from './core-api/routes/validation/schema-registry';

// Lazy: only resolved when `useTypescriptMigrations` is true (default false)
let lazyTsUtils: typeof import('@strapi/typescript-utils') | undefined;
const tsUtils = (): typeof import('@strapi/typescript-utils') => {
  if (!lazyTsUtils) {
    lazyTsUtils = require('@strapi/typescript-utils');
  }
  return lazyTsUtils as typeof import('@strapi/typescript-utils');
};

/**
 * A loaded module (`strapi.plugin(name)`, `strapi.api(name)`) as the plugins and APIs registries
 * hold it, without the members its public strict type does not check against it: the lifecycles,
 * which only `@strapi/core` calls and the public type leaves out; and the lookups and the
 * `services` map, whose registered contracts are the registries' claim. Without strict types,
 * `unknown`: develop's plugin and module types are not checked against the runtime module.
 */
type CheckedLoadedModule = Core.IsStrict extends false
  ? unknown
  : Omit<
      Core.RegisteredModule,
      | 'bootstrap'
      | 'register'
      | 'destroy'
      | 'isDestroyed'
      | 'load'
      | 'service'
      | 'controller'
      | 'policy'
      | 'middleware'
      | 'services'
    >;

/** The registered contract of each name, by lookup. */
type ServiceContracts = { [TUID in Core.RegisteredServiceUID]: Core.ServiceFor<TUID> };
type ControllerContracts = { [TUID in Core.RegisteredControllerUID]: Core.ControllerFor<TUID> };
type PolicyContracts = {
  [TName in Core.RegisteredPolicyName]: Core.Policy<Core.PolicyConfigFor<TName>>;
};
type MiddlewareContracts = {
  [TName in Core.RegisteredMiddlewareName]: Core.MiddlewareFactory<Core.MiddlewareConfigFor<TName>>;
};

/**
 * The registered names whose contract the type argument `T` extends. A class cannot declare one
 * overload per name, as `Core.Strapi` does: these name sets check `T` against the contract of the
 * name that the call passes.
 */
type AcceptedNames<TContracts, T> = {
  [TName in keyof TContracts]: [T] extends [TContracts[TName]] ? TName : never;
}[keyof TContracts] &
  string;

/** The registered names whose contract the type argument `T` does not extend. */
type RefusedNames<TContracts, T> = Exclude<keyof TContracts & string, AcceptedNames<TContracts, T>>;

class Strapi extends Container implements Core.Strapi {
  // `Core.Strapi['app']`: `any` without strict types, as on develop (`define-app.test.ts` pins it)
  app: Core.IsStrict extends false ? any : Core.AppModule | undefined;

  isLoaded: boolean = false;

  /**
   * destroy() can run twice: a transfer provider closes the instance, then the
   * CLI calls destroy() again. The second call returns once the first has
   * succeeded. A call that overlaps one in progress shares its promise. A call
   * that failed can run again, from the step that did not finish.
   */
  private destroyed = false;

  private destroyPromise?: Promise<void>;

  private destroyStage?: number;

  internal_config: Record<string, unknown> = {};

  private readonly openOnStart: boolean | undefined;

  constructor(opts: StrapiOptions) {
    super();

    this.internal_config = loadConfiguration(opts);
    this.openOnStart = opts.open;

    this.registerInternalServices();

    for (const provider of providers) {
      provider.init?.(this);
    }
  }

  get admin(): Core.Strapi['admin'] {
    return this.get('admin');
  }

  get ai(): Modules.AI.AiNamespace {
    return this.get('ai');
  }

  get EE(): boolean {
    return utils.ee.isEE;
  }

  get ee(): Core.Strapi['ee'] {
    // With strict types, `features.get` returns the feature named by its argument, which
    // `list().find()` cannot express: only the feature reads take the contract's types.
    return utils.ee as Omit<typeof utils.ee, 'features'> & {
      features: Core.Strapi['ee']['features'];
    };
  }

  get dirs(): Core.StrapiDirectories {
    return this.config.get('dirs');
  }

  get reload(): Core.Reloader {
    return this.get('reload');
  }

  get db(): Core.Strapi['db'] {
    return this.get('db');
  }

  get requestContext(): Modules.RequestContext.RequestContext {
    return this.get('requestContext');
  }

  get customFields(): Modules.CustomFields.CustomFields {
    return this.get('customFields');
  }

  get entityValidator(): Modules.EntityValidator.EntityValidator {
    return this.get('entityValidator');
  }

  /**
   * @deprecated `strapi.entityService` will be removed in the next major version
   */
  get entityService(): Modules.EntityService.EntityService {
    return this.get('entityService');
  }

  get documents(): Modules.Documents.Service {
    return this.get('documents');
  }

  get localization(): Modules.Localization.Service {
    return this.get('localization');
  }

  get features(): FeaturesService {
    return this.get('features');
  }

  get fetch(): Modules.Fetch.Fetch {
    return this.get('fetch');
  }

  get cron(): Modules.Cron.CronService {
    return this.get('cron');
  }

  get log(): Logger {
    return this.get('logger');
  }

  get startupLogger(): Core.StartupLogger {
    return this.get('startupLogger');
  }

  /** Typed as `Core.Strapi['eventHub']`: with strict types, registered events follow the registry. */
  get eventHub(): Core.Strapi['eventHub'] {
    return this.get('eventHub');
  }

  get fs(): Core.StrapiFS {
    return this.get('fs');
  }

  /** Typed as `Core.Strapi['server']`: with strict types, the router follows `Modules.Server`. */
  get server(): Core.Strapi['server'] {
    return this.get('server');
  }

  get telemetry(): Modules.Metrics.TelemetryService {
    return this.get('telemetry');
  }

  get sessionManager(): Modules.SessionManager.SessionManagerService {
    return this.get('sessionManager');
  }

  /** Typed as `Core.Strapi['store']`: with strict types, reads and writes follow the store registry. */
  get store(): Core.Strapi['store'] {
    return this.get('coreStore');
  }

  get config() {
    return this.get('config');
  }

  get services() {
    return this.get('services').getAll();
  }

  // Registry trust boundary: the services registry holds `Core.Service | undefined`. The registered
  // contract of `uid` is the registries' claim, not checked here (overload, as `getModel`).
  // A type argument on a registered name, with strict types (`Core.Strapi['service']`): returned for
  // the names whose registered contract it extends, refused for the others. Without a type argument,
  // `T` keeps its default, `never`, and only the last overload applies.
  service<T = never>(
    uid: [T] extends [never] ? never : AcceptedNames<ServiceContracts, T>
  ): NoInfer<T>;
  service<T = never>(
    uid: [T] extends [never] ? never : RefusedNames<ServiceContracts, T>
  ): Core.TypeArgumentOnRegisteredName<RefusedNames<ServiceContracts, T>>;
  service<T = unknown, TUID extends Core.ServiceLookupName = Core.ServiceLookupName>(
    uid: TUID
  ): Core.IsStrict extends false ? any : Core.ServiceLookup<TUID, T>;
  service(uid: string) {
    return this.get('services').get(uid);
  }

  get controllers() {
    return this.get('controllers').getAll();
  }

  // Registry trust boundary: the controllers registry holds `Core.Controller | undefined`. The
  // registered contract of `uid` is the registries' claim, not checked here (overload, as
  // `getModel`).
  // A type argument on a registered name, with strict types (`Core.Strapi['controller']`): returned for
  // the names whose registered contract it extends, refused for the others. Without a type argument,
  // `T` keeps its default, `never`, and only the last overload applies.
  controller<T = never>(
    uid: [T] extends [never] ? never : AcceptedNames<ControllerContracts, T>
  ): NoInfer<T>;
  controller<T = never>(
    uid: [T] extends [never] ? never : RefusedNames<ControllerContracts, T>
  ): Core.TypeArgumentOnRegisteredName<RefusedNames<ControllerContracts, T>>;
  controller<T = unknown, TUID extends Core.ControllerLookupName = Core.ControllerLookupName>(
    uid: TUID
  ): Core.IsStrict extends false ? any : Core.ControllerLookup<TUID, T>;
  controller(uid: string) {
    return this.get('controllers').get(uid);
  }

  // The registry's string-keyed record, which `Schema.ContentTypes` alone does not expose: the
  // content-types sync hooks and the core store receive it as such. Without strict types, as on develop.
  get contentTypes(): Core.IsStrict extends true
    ? Readonly<Schema.ContentTypes & Record<string, Struct.ContentTypeSchema>>
    : Schema.ContentTypes {
    return this.get('content-types').getAll();
  }

  contentType(name: UID.ContentType) {
    return this.get('content-types').get(name);
  }

  get components(): Schema.Components {
    return this.get('components').getAll();
  }

  get policies() {
    return this.get('policies').getAll();
  }

  // Registry trust boundary: the policies registry holds `Core.Policy | undefined`. The registered
  // contract of `name` is the registries' claim, not checked here (overload, as `getModel`).
  // A type argument on a registered name, with strict types (`Core.Strapi['policy']`): returned for
  // the names whose registered contract it extends, refused for the others. Without a type argument,
  // `T` keeps its default, `never`, and only the last overload applies.
  policy<T = never>(
    name: [T] extends [never] ? never : AcceptedNames<PolicyContracts, T>
  ): NoInfer<T>;
  policy<T = never>(
    name: [T] extends [never] ? never : RefusedNames<PolicyContracts, T>
  ): Core.TypeArgumentOnRegisteredName<RefusedNames<PolicyContracts, T>>;
  policy<T = unknown, TName extends Core.PolicyLookupName = Core.PolicyLookupName>(
    name: TName
  ): Core.IsStrict extends false ? any : Core.PolicyLookup<TName, T>;
  // The overloads type the result; the registry value is not checked against them.
  policy(name: string): unknown {
    return this.get('policies').get(name);
  }

  // Registry trust boundary: the middlewares registry holds `Record<string, Core.Middleware>`. The
  // registered entries are the registries' claim, not checked here (explicit container type
  // argument).
  get middlewares(): Core.IsStrict extends true ? Core.Strapi['middlewares'] : any {
    return this.get<{ getAll(): Core.Strapi['middlewares'] }>('middlewares').getAll();
  }

  // Registry trust boundary: the middlewares registry holds `Core.Middleware`. The registered
  // contract of `name` is the registries' claim, not checked here (overload, as `getModel`).
  // A type argument on a registered name, with strict types (`Core.Strapi['middleware']`): returned for
  // the names whose registered contract it extends, refused for the others. Without a type argument,
  // `T` keeps its default, `never`, and only the last overload applies.
  middleware<T = never>(
    name: [T] extends [never] ? never : AcceptedNames<MiddlewareContracts, T>
  ): NoInfer<T>;
  middleware<T = never>(
    name: [T] extends [never] ? never : RefusedNames<MiddlewareContracts, T>
  ): Core.TypeArgumentOnRegisteredName<RefusedNames<MiddlewareContracts, T>>;
  middleware<T = unknown, TName extends Core.MiddlewareLookupName = Core.MiddlewareLookupName>(
    name: TName
  ): Core.IsStrict extends false ? any : Core.MiddlewareLookup<TName, T>;
  // The overloads type the result; the registry value is not checked against them.
  middleware(name: string): unknown {
    return this.get('middlewares').get(name);
  }

  // Registry trust boundary: the plugins registry holds `Core.RegisteredModule` values. The
  // registered entries are the registries' claim, not checked here (explicit container type
  // argument).
  get plugins(): Core.Strapi['plugins'] {
    return this.get<{ getAll(): Core.Strapi['plugins'] }>('plugins').getAll();
  }

  // Registry trust boundary: the plugins registry holds `Core.RegisteredModule`. The overload's
  // registered lookups and `services` are the registries' claim; the implementation's
  // return type checks the other members against the runtime module (see `CheckedLoadedModule`).
  plugin<TName extends string>(
    name: TName
  ): Core.IsStrict extends false ? Core.Plugin : Core.PluginOf<TName>;
  plugin(name: string): CheckedLoadedModule {
    return this.get('plugins').get(name);
  }

  // Registry trust boundary: the hooks registry holds `unknown` values. The registered entries are
  // the registries' claim, not checked here (explicit container type argument).
  get hooks(): Core.IsStrict extends true ? Core.Strapi['hooks'] : any {
    return this.get<{ getAll(): Core.Strapi['hooks'] }>('hooks').getAll();
  }

  // Registry trust boundary: the hooks registry holds `HookFor<name> | undefined`. The registered
  // contract of `name` is the registries' claim, not checked here (overload, as `getModel`).
  hook<T = unknown, TName extends Core.HookLookupName = Core.HookLookupName>(
    name: TName
  ): Core.IsStrict extends false ? any : Core.HookLookup<TName, T>;
  hook(name: string) {
    return this.get('hooks').get(name);
  }

  // Registry trust boundary: the apis registry holds `Core.RegisteredModule` values. The registered
  // entries are the registries' claim, not checked here (explicit container type argument).
  get apis(): Core.IsStrict extends true ? Core.Strapi['apis'] : any {
    return this.get<{ getAll(): Core.Strapi['apis'] }>('apis').getAll();
  }

  // Registry trust boundary: the apis registry holds `Core.RegisteredModule`. As for `plugin`, the
  // implementation's return type checks the members the registries do not claim.
  api<TName extends string>(
    name: TName
  ): Core.IsStrict extends false ? Core.Module : Core.ModuleOf<`api::${TName}`>;
  api(name: string): CheckedLoadedModule {
    return this.get('apis').get(name);
  }

  get auth() {
    return this.get('auth');
  }

  get contentAPI() {
    return this.get('content-api');
  }

  get contentAPISchemaRegistry(): Core.ContentAPISchemaRegistry {
    return this.get('content-api-schema-registry');
  }

  get sanitizers() {
    return this.get('sanitizers');
  }

  get validators() {
    return this.get('validators');
  }

  async start() {
    try {
      if (!this.isLoaded) {
        await this.load();
      }

      await this.listen();

      return this;
    } catch (error) {
      return this.stopWithError(error);
    }
  }

  // TODO: split into more providers
  registerInternalServices() {
    const config = createConfigProvider(this.internal_config, this);

    const logger = createLogger({
      level: 'http', // Strapi defaults to level 'http'
      ...config.get<Record<string, unknown> | undefined>('logger'), // DEPRECATED
      ...config.get('server.logger.config'),
    });

    warnDeprecatedServerConfig(config, logger);

    // Instantiate the Strapi container
    this.add('config', () => config)
      .add('query-params', createQueryParamService(this))
      .add('content-api', createContentAPI(this))
      .add('content-api-schema-registry', () => createContentAPISchemaRegistry())
      .add('auth', createAuth())
      .add('server', () => createServer(this))
      .add('fs', () => createStrapiFs(this))
      .add('eventHub', () => createEventHub())
      .add('startupLogger', () => utils.createStartupLogger(this))
      .add('logger', () => logger)
      .add('fetch', () => utils.createStrapiFetch(this))
      .add('features', () => createFeaturesService(this))
      .add('requestContext', requestContext)
      .add('customFields', createCustomFields(this))
      .add('entityValidator', entityValidator)
      .add('entityService', () => createEntityService({ strapi: this, db: this.db }))
      .add('documents', () => createDocumentService(this))
      .add('localization', () => createLocalizationService())
      .add('db', () => {
        const useTSM = this.config.get('database.settings.useTypescriptMigrations') === true;
        const tsDir = useTSM ? tsUtils().resolveOutDirSync(this.dirs.app.root) : null;
        const tsMigrationsEnabled = useTSM && tsDir;
        const projectDir = tsMigrationsEnabled ? tsDir : this.dirs.app.root;
        return new Database(
          _.merge(this.config.get('database'), {
            logger,
            getPhase: () => (this.isLoaded ? 'runtime' : 'boot'),
            settings: {
              migrations: {
                dir: path.join(projectDir, 'database/migrations'),
              },
            },
          })
        );
      })
      .add('reload', () => createReloader(this))
      .add('content-source-maps', () => createContentSourceMapsService(this));
  }

  sendStartupTelemetry() {
    // Emit started event.
    // do not await to avoid slower startup
    // This event is anonymous
    this.telemetry
      .send('didStartServer', {
        groupProperties: {
          database: this.config.get('database.connection.client'),
          plugins: Object.keys(this.plugins),
          numberOfAllContentTypes: _.size(this.contentTypes), // TODO: V5: This event should be renamed numberOfContentTypes in V5 as the name is already taken to describe the number of content types using i18n.
          numberOfComponents: _.size(this.components),
          numberOfDynamicZones: getNumberOfDynamicZones(),
          numberOfConditionalFields: getNumberOfConditionalFields(),
          ...getSchemaSnapshot(this.contentTypes, this.components, (contentType) =>
            this.localization.isLocalizedContentType(contentType)
          ),
          numberOfCustomControllers: Object.values<Core.Controller>(this.controllers).filter(
            // TODO: Fix this at the content API loader level to prevent future types issues
            (controller) => controller !== undefined && factories.isCustomController(controller)
          ).length,
          environment: this.config.get('environment'),
          // TODO: to add back
          // providers: this.config.installedProviders,
        },
      })
      .catch(this.log.error);
  }

  getCustomizations() {
    return detectCustomizations(this);
  }

  async openAdmin({ isInitialized }: { isInitialized: boolean }) {
    const shouldOpen = utils.shouldOpenAdmin({
      environment: this.config.get('environment'),
      autoOpen: this.config.get('admin.autoOpen', true),
      open: this.openOnStart,
      isInitialized,
    });

    if (shouldOpen) {
      try {
        await utils.openBrowser(this.config);
        this.telemetry.send('didOpenTab');
      } catch {
        this.telemetry.send('didNotOpenTab');
      }
    }
  }

  async postListen() {
    const isInitialized = await utils.isInitialized(this);

    this.startupLogger.logStartupMessage({ isInitialized });

    this.log.info('Strapi started successfully');
    this.sendStartupTelemetry();
    this.openAdmin({ isInitialized });
  }

  /**
   * Add behaviors to the server
   */
  async listen() {
    return new Promise<void>((resolve, reject) => {
      const onListen = async () => {
        try {
          await this.postListen();

          resolve();
        } catch (error) {
          reject(error);
        }
      };

      const listenSocket = this.config.get('server.socket');

      if (listenSocket) {
        this.server.listen(listenSocket, onListen);
      } else {
        const { host, port } = this.config.get('server');

        this.server.listen(port, host, onListen);
      }
    });
  }

  stopWithError(err: unknown, customMessage?: string): never {
    this.log.debug(`⛔️ Server wasn't able to start properly.`);
    if (customMessage) {
      this.log.error(customMessage);
    }

    this.log.error(err);
    return this.stop();
  }

  stop(exitCode = 1): never {
    this.destroy();

    if (this.config.get('autoReload')) {
      process.send?.('stop');
    }

    // Kill process
    process.exit(exitCode);
  }

  async load() {
    await this.register();
    await this.bootstrap();

    this.isLoaded = true;

    return this;
  }

  async register() {
    // @ts-expect-error: init is internal
    this.ee.init(this.dirs.app.root, this.log);

    for (const provider of providers) {
      await provider.register?.(this);
    }

    await this.runPluginsLifecycles(utils.LIFECYCLES.REGISTER);
    await this.runUserLifecycles(utils.LIFECYCLES.REGISTER);

    // NOTE: Swap type customField for underlying data type
    utils.convertCustomFieldType(this);

    return this;
  }

  async bootstrap() {
    this.configureGlobalProxy();

    const schemas = [...Object.values(this.contentTypes), ...Object.values(this.components)];

    utils.validateDynamicZoneComponents(schemas, this.components);

    const models = [
      ...utils.transformContentTypesToModels(schemas, this.db.metadata.identifiers),
      ...this.get('models').get(),
    ];

    // Models and content types registered or extended from now on do not reach the database
    markDatabaseModelsBuilt(this);

    await this.db.init({ models });

    let oldContentTypes;
    if (await this.db.getSchemaConnection().hasTable(coreStoreModel.tableName)) {
      oldContentTypes = await this.store.get({
        type: 'strapi',
        name: 'content_types',
        key: 'schema',
      });
    }

    await this.hook('strapi::content-types.beforeSync').call({
      oldContentTypes,
      contentTypes: this.contentTypes,
    });

    // NOTE: commenting out repair logic for now as it is causing relationship loss in some cases
    // will revisit soon in the future PR

    const status = await this.db.schema.sync();

    // // if schemas have changed, run repairs
    if (status === 'CHANGED') {
      await this.db.repair.removeOrphanMorphType({ pivot: 'component_type' });
      await this.db.repair.removeOrphanMorphType({ pivot: 'related_type' });
    }

    const alreadyRanComponentRepair = await this.store.get({
      type: 'strapi',
      key: 'unidirectional-join-table-repair-ran',
    });

    if (!alreadyRanComponentRepair) {
      await this.db.repair.processUnidirectionalJoinTables(cleanComponentJoinTable);
      await this.store.set({
        type: 'strapi',
        key: 'unidirectional-join-table-repair-ran',
        value: true,
      });
    }

    if (this.EE) {
      await utils.ee.checkLicense({ strapi: this });
    }

    await this.hook('strapi::content-types.afterSync').call({
      oldContentTypes,
      contentTypes: this.contentTypes,
    });

    await this.store.set({
      type: 'strapi',
      name: 'content_types',
      key: 'schema',
      value: this.contentTypes,
    });

    await this.server.initMiddlewares();
    this.server.initRouting();

    await this.contentAPI.permissions.registerActions();

    await this.runPluginsLifecycles(utils.LIFECYCLES.BOOTSTRAP);

    for (const provider of providers) {
      await provider.bootstrap?.(this);
    }

    await this.runUserLifecycles(utils.LIFECYCLES.BOOTSTRAP);

    // Runs once every module, provider and the app have bootstrapped
    await this.hook('strapi::app.afterBootstrap').call();

    warnAboutRoutesAddedAfterRouting(this);

    return this;
  }

  configureGlobalProxy() {
    const globalProxy = this.config.get('server.proxy.global');
    const httpProxy = this.config.get('server.proxy.http') || globalProxy;
    const httpsProxy = this.config.get('server.proxy.https') || globalProxy;

    if (!httpProxy && !httpsProxy) {
      return;
    }

    bootstrapGlobalAgent();

    if (httpProxy) {
      this.log.info(`Using HTTP proxy: ${httpProxy}`);
      (global as any).GLOBAL_AGENT.HTTP_PROXY = httpProxy;
    }

    if (httpsProxy) {
      this.log.info(`Using HTTPS proxy: ${httpsProxy}`);
      (global as any).GLOBAL_AGENT.HTTPS_PROXY = httpsProxy;
    }
  }

  async destroy() {
    if (this.destroyed) {
      return;
    }

    if (!this.destroyPromise) {
      this.destroyPromise = this.shutdown().catch((error) => {
        this.destroyPromise = undefined;
        throw error;
      });
    }

    return this.destroyPromise;
  }

  private async shutdown() {
    if ((this.destroyStage ?? 0) < 1) {
      this.log.info('Shutting down Strapi');
      await this.runPluginsLifecycles(utils.LIFECYCLES.DESTROY);
      this.destroyStage = 1;
    }

    if ((this.destroyStage ?? 0) < 2) {
      for (const provider of providers) {
        await provider.destroy?.(this);
      }
      this.destroyStage = 2;
    }

    if ((this.destroyStage ?? 0) < 3) {
      await this.runUserLifecycles(utils.LIFECYCLES.DESTROY);
      this.destroyStage = 3;
    }

    if ((this.destroyStage ?? 0) < 4) {
      await this.server.destroy();
      this.destroyStage = 4;
    }

    if ((this.destroyStage ?? 0) < 5) {
      this.eventHub.destroy();
      this.destroyStage = 5;
    }

    if ((this.destroyStage ?? 0) < 6) {
      await this.db?.destroy();
      this.destroyStage = 6;
    }

    if ((this.destroyStage ?? 0) < 7) {
      process.removeAllListeners();
      this.destroyStage = 7;
    }

    if ((this.destroyStage ?? 0) < 8) {
      // @ts-expect-error: Allow clean delete of global.strapi to allow re-instanciation
      delete global.strapi;
      this.destroyStage = 8;
    }

    this.app = undefined;
    this.isLoaded = false;

    if ((this.destroyStage ?? 0) < 9) {
      // The container stays registered. API tests keep this object, and the
      // test helper clears the service maps after destroy() succeeds.
      this.log.info('Strapi has been shut down');
      this.destroyStage = 9;
    }

    this.destroyed = true;
  }

  async runPluginsLifecycles(lifecycleName: 'register' | 'bootstrap' | 'destroy') {
    // plugins
    await this.get('modules')[lifecycleName]();
  }

  async runUserLifecycles(lifecycleName: 'register' | 'bootstrap' | 'destroy') {
    // user
    const userLifecycleFunction = this.app && this.app[lifecycleName];
    if (typeof userLifecycleFunction === 'function') {
      await userLifecycleFunction({ strapi: this });
    }
  }

  getModel(uid: UID.ContentType): Schema.ContentType;
  getModel(uid: UID.Component): Schema.Component;
  getModel<TUID extends UID.Schema>(uid: TUID): Schema.ContentType | Schema.Component | undefined {
    // Looked up on the registries directly rather than through the `contentTypes` /
    // `components` getters. Those getters call `getAll()`, and the content-type registry
    // builds a fresh copy of every registered schema on each call. Reading `uid in
    // this.contentTypes` and then `this.contentTypes[uid]` therefore built that copy
    // twice per lookup, and a component uid built it four times over. `getModel` runs
    // once per relation, component, media and dynamic-zone node of every sanitized
    // response, which made this the single hottest path in a REST request.
    const contentType = this.get('content-types').get(uid as UID.ContentType);

    if (contentType !== undefined) {
      return contentType;
    }

    return this.get('components').get(uid as UID.Component);
  }

  /**
   * @deprecated Use `strapi.db.query` instead
   */
  query(uid: UID.Schema) {
    return this.db.query(uid);
  }
}

export interface StrapiOptions {
  appDir: string;
  distDir: string;
  autoReload?: boolean;
  serveAdminPanel?: boolean;
  /**
   * Open the admin in a browser after the server listens, in development only. `true` always
   * opens it, `false` never does. `undefined` keeps the default: only when no admin user exists
   * and `admin.autoOpen` is not `false`. Not part of the app config.
   */
  open?: boolean;
}

export default Strapi;
