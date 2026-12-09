import { omit, pick } from 'lodash';
import type { Core, Providers, UID, Utils } from '@strapi/types';

import { createController } from './core-api/controller';
import { CoreContentTypeRouteValidator } from './core-api/routes/validation';
import { createService } from './core-api/service';
import { createRoutes } from './core-api/routes';

const symbols = {
  CustomController: Symbol('StrapiCustomCoreController'),
} as const;

type WithStrapiCallback<T> = T | (<S extends { strapi: Core.Strapi }>(params: S) => T);

/**
 * Without config, as `strapi generate` writes a controller, or with a config that adds no action
 * (`{}`, `() => ({})`, `undefined`), the factory has no action to infer: `TController` would fall
 * back to its constraint, whose index signature accepts any action name. With strict types,
 * `TController` then defaults to no action, as for `createCoreService`.
 */
const createCoreController = <
  TUID extends UID.ContentType,
  TController extends Core.CoreAPI.Controller.Extendable<TUID> = Core.IsStrict extends true
    ? NonNullable<unknown>
    : Core.CoreAPI.Controller.Extendable<TUID>,
  // `this` of the actions, never inferred (see `Core.CoreAPI.Controller.FactoryConfig`).
  TThis = TController,
>(
  uid: TUID,
  cfg?: WithStrapiCallback<Core.CoreAPI.Controller.FactoryConfig<TUID, TController, TThis>>
) => {
  return ({
    strapi,
  }: {
    strapi: Core.Strapi;
  }): TController & Core.CoreAPI.Controller.ContentType<TUID> => {
    const baseController = createController({ contentType: strapi.contentType(uid) });

    const userCtrl = typeof cfg === 'function' ? cfg({ strapi }) : (cfg ?? ({} as any));

    for (const methodName of Object.keys(baseController) as Array<keyof typeof baseController>) {
      if (userCtrl[methodName] === undefined) {
        userCtrl[methodName] = baseController[methodName];
      }
    }

    Object.setPrototypeOf(userCtrl, baseController);

    const isCustom = typeof cfg !== 'undefined';
    if (isCustom) {
      Object.defineProperty(userCtrl, symbols.CustomController, {
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }

    return userCtrl;
  };
};

/**
 * The members that the contract registered for `TUID` adds to the core service of its content type,
 * e.g. `total` of `ServiceContract = Core.CoreAPI.Service.ContentType<uid> & { total(): … }`.
 * `unknown` when `TUID` has no contract, or only the type its module provides (see
 * `Core.ServiceFactoryUID`).
 */
type ContractMembers<TUID extends UID.ContentType> = TUID extends Core.ServiceFactoryUID
  ? Omit<Core.ServiceFor<TUID>, keyof Core.CoreAPI.Service.ContentType<TUID>>
  : unknown;

/**
 * A core service config with strict types: `this` is the service. The overrides in `this` come
 * from `TThis`, which defaults to `TService` and has no inference site, so a method that returns a
 * value computed from `this` does not fix `TService` before the config's type is known (see
 * `Core.CoreAPI.Controller.FactoryConfig`).
 *
 * When `TUID` has a registered contract, the config must define the members the contract adds
 * ({@link ContractMembers}), and their parameters take the contract's types. The conditional
 * resolves the config before TypeScript reads the contextual type of a member: the generic
 * `Partial<…>` would otherwise give every member the `any` parameters of the service `Generic`.
 */
type StrictCoreServiceConfig<
  TUID extends UID.ContentType,
  TService extends Core.CoreAPI.Service.Extendable<TUID>,
  TThis,
> = [TUID] extends [unknown]
  ? Partial<Core.CoreAPI.Service.Extendable<TUID> & TService> &
      ContractMembers<TUID> &
      ThisType<
        StrictCoreServiceThis<Core.CoreAPI.Service.Extendable<TUID> & ContractMembers<TUID> & TThis>
      >
  : never;

/**
 * `this` in a core service config with strict types: the members of `TService`, and any other
 * member through an index signature whose methods return `unknown`. When a method returns a value
 * computed from `this`, `TThis` is the constraint, so a sibling method is only known through the
 * index signature; the service `Generic` would make it `(...args: any[]) => any`.
 */
type StrictCoreServiceThis<TService> = {
  [TKey in keyof TService as string extends TKey ? never : TKey]: TService[TKey];
} & { [name: string]: (...args: unknown[]) => unknown };

/**
 * `createCoreService` with strict types. Without config, as `strapi generate` writes a service, the
 * factory has no override to infer: `TService` would fall back to its constraint, whose legacy
 * members win overload resolution over the strict ones. A config that adds no member (`{}`,
 * `() => ({})`, `undefined`) has none either: `TService` then defaults to no override.
 */
type StrictCreateCoreService = {
  <TUID extends UID.ContentType>(
    uid: TUID
  ): ({ strapi }: { strapi: Core.Strapi }) => Core.CoreAPI.Service.ContentType<TUID>;
  <
    TUID extends UID.ContentType,
    TService extends Core.CoreAPI.Service.Extendable<TUID> = NonNullable<unknown>,
    TThis = TService,
  >(
    uid: TUID,
    cfg?: WithStrapiCallback<StrictCoreServiceConfig<TUID, TService, TThis>>
  ): ({ strapi }: { strapi: Core.Strapi }) => TService & Core.CoreAPI.Service.ContentType<TUID>;
};

/**
 * `createCoreService` with the signature it had before strict types: without strict types,
 * applications call it as is. Any other signature can change how TypeScript types `this` in the
 * config: with the strict overloads, a custom sibling read through `this` gets its own type instead
 * of `any`.
 */
function createPermissiveCoreService<
  TUID extends UID.ContentType,
  TService extends Core.CoreAPI.Service.Extendable<TUID>,
>(
  uid: TUID,
  cfg?: WithStrapiCallback<Utils.PartialWithThis<Core.CoreAPI.Service.Extendable<TUID> & TService>>
) {
  return ({
    strapi,
  }: {
    strapi: Core.Strapi;
  }): TService & Core.CoreAPI.Service.ContentType<TUID> => {
    const baseService = createService({ contentType: strapi.contentType(uid) });

    const userService = typeof cfg === 'function' ? cfg({ strapi }) : (cfg ?? ({} as any));

    for (const methodName of Object.keys(baseService) as Array<keyof typeof baseService>) {
      if (userService[methodName] === undefined) {
        userService[methodName] = baseService[methodName];
      }
    }

    Object.setPrototypeOf(userService, baseService);
    return userService;
  };
}

const createCoreService: Core.IsStrict extends true
  ? StrictCreateCoreService
  : typeof createPermissiveCoreService = createPermissiveCoreService;

function createCoreRouter<T extends UID.ContentType>(
  uid: T,
  cfg?: Core.CoreAPI.Router.RouterConfig<T>
): Core.CoreAPI.Router.Router {
  const { prefix, config = {}, only, except, type = 'content-api' } = cfg ?? {};
  let routes: Core.CoreAPI.Router.Route[];

  return {
    type,
    prefix,
    get routes(): Core.CoreAPI.Router.Route[] {
      if (!routes) {
        const contentType = strapi.contentType(uid);

        const defaultRoutes = createRoutes({ contentType, strapi });
        const keys = Object.keys(defaultRoutes) as Array<keyof typeof defaultRoutes>;

        keys.forEach((routeName) => {
          const defaultRoute = defaultRoutes[routeName];

          defaultRoute.config = (config[routeName] ?? {}) as Core.RouteConfig;
        });

        const availableRoutes = except ? omit(defaultRoutes, except) : defaultRoutes;
        const selectedRoutes = only ? pick(availableRoutes, only) : availableRoutes;

        routes = Object.values(selectedRoutes);
      }

      return routes;
    },
  };
}

const createCoreValidator = <T extends UID.ContentType>(
  uid: T,
  strapi: Core.Strapi
): CoreContentTypeRouteValidator => {
  return new CoreContentTypeRouteValidator(strapi, uid);
};

const isCustomController = <T extends Core.Controller>(controller: T): boolean => {
  return symbols.CustomController in controller;
};

/**
 * Types an upload provider module where an application writes it, and returns it unchanged, with its
 * own type: `init`'s parameters and the members outside the contract keep theirs. Editors complete
 * the contract members in JavaScript too. Annotate `init`'s options; without an annotation they are
 * the `providerOptions` record of the upload config.
 *
 * The upload plugin `require`s the module and reads `init` from it, with no `.default` interop, so
 * the module must be the CommonJS export itself: `export =` in TypeScript, `module.exports =` in
 * JavaScript. Omit the provider members you do not implement.
 *
 * The plugin wraps the provider's enumerable function members, and the contract methods it reads
 * through the prototype, in an async function whose options argument, the second one or the third
 * for `replace` and `replaceStream`, defaults to the method's `actionOptions` entry. Arguments after
 * the options are forwarded as is. A provider-specific method on a class prototype is not exposed.
 *
 * A provider package checks its module with `satisfies Providers.Upload.Factory<Options>` instead,
 * which needs no runtime dependency on Strapi.
 *
 * @template TModule - The module itself. Pass it explicitly to type the module from a declared type.
 * @template TOptions - `init`'s options, inferred from its annotation: an object type, inline or an
 * interface. Inferred apart from the module, so the options need no index signature.
 *
 * @example
 * import { factories } from '@strapi/strapi';
 *
 * export = factories.createUploadProvider({
 *   init(options: { baseUrl: string }) {
 *     return {
 *       async uploadStream(file) { file.url = `${options.baseUrl}/${file.hash}${file.ext}`; },
 *       async delete(file) {},
 *     };
 *   },
 * });
 */
const createUploadProvider = <
  TModule extends Providers.Upload.Factory<TOptions>,
  TOptions extends object = TModule extends Providers.Upload.Factory<infer TInit>
    ? TInit
    : Record<string, unknown>,
>(
  module: TModule & Providers.Upload.Factory<TOptions>
): TModule => module;

export {
  createCoreController,
  createCoreService,
  createCoreRouter,
  createCoreValidator,
  createUploadProvider,
  isCustomController,
};
