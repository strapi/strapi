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

const createCoreController = <
  TUID extends UID.ContentType,
  TController extends Core.CoreAPI.Controller.Extendable<TUID>,
>(
  uid: TUID,
  cfg?: WithStrapiCallback<Core.CoreAPI.Controller.FactoryConfig<TUID, TController>>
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

function createCoreService<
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

/**
 * Types a GraphQL provider module where an application writes it, and returns it unchanged, with
 * its own type: `init`'s parameters and any members outside the contract keep theirs. Editors
 * complete the contract members in JavaScript too. Annotate `init`'s options to narrow
 * `providerOptions`, `schema`, `validationRules`, or `formatError`; without an annotation
 * `providerOptions` is `Record<string, unknown>` and the GraphQL-specific generics are `unknown`.
 *
 * A provider package checks its module with `satisfies Providers.GraphQL.Factory<Options>` instead,
 * which needs no runtime dependency on Strapi.
 *
 * @template TModule - The module itself. Pass it explicitly to type the module from a declared type.
 * @template TOptions - `providerOptions`, inferred from `init`'s annotation.
 * @template TSchema - Executable GraphQL schema type, inferred from `init`'s annotation.
 * @template TValidationRule - Validation rule type, inferred from `init`'s annotation.
 * @template TError - Raw error type passed to `formatError`, inferred from `init`'s annotation.
 *
 * @example
 * import { factories } from '@strapi/strapi';
 *
 * export = factories.createGraphQLProvider({
 *   init(options) {
 *     return {
 *       async fetch(request, context) {
 *         return new Response(JSON.stringify({ data: null }));
 *       },
 *       isPlaygroundEnabled: () => Boolean(options.landingPage),
 *     };
 *   },
 * });
 */
const createGraphQLProvider = <
  TModule extends Providers.GraphQL.Factory<TOptions, TSchema, TValidationRule, TError>,
  TOptions extends object = TModule extends Providers.GraphQL.Factory<
    infer TInitOptions,
    any,
    any,
    any
  >
    ? TInitOptions
    : Record<string, unknown>,
  TSchema = TModule extends Providers.GraphQL.Factory<any, infer TInitSchema, any, any>
    ? TInitSchema
    : unknown,
  TValidationRule = TModule extends Providers.GraphQL.Factory<any, any, infer TInitRule, any>
    ? TInitRule
    : unknown,
  TError = TModule extends Providers.GraphQL.Factory<any, any, any, infer TInitError>
    ? TInitError
    : unknown,
>(
  module: TModule & Providers.GraphQL.Factory<TOptions, TSchema, TValidationRule, TError>
): TModule => module;

export {
  createCoreController,
  createCoreService,
  createCoreRouter,
  createCoreValidator,
  createGraphQLProvider,
  createUploadProvider,
  isCustomController,
};
