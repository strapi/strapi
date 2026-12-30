import { omit, pick } from 'lodash';
import type { Core, Providers, UID, Utils } from '@strapi/types';
import { markRequestAsParsed } from '@strapi/utils';

import { createController } from './core-api/controller';
import { CoreContentTypeRouteValidator } from './core-api/routes/validation';
import { createService } from './core-api/service';
import { createRoutes } from './core-api/routes';
import {
  assertParamsInPath,
  assertRouteRequest,
  createValidatedInputParser,
  setRouteParser,
  type ParsedRequest,
} from './services/server/validated-input';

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

// The request a controller action or a route middleware receives.
type RouteContext = Parameters<Core.MiddlewareHandler>[0];

// The contexts `parseInput` accepts: the Koa context, or the policy context of a route policy, which
// copies its own properties.
type ParseInputContext = RouteContext | Core.PolicyContext;

// The route keeps its `config` and a string handler as written, not widened to `Core.RouteConfig`
// and `string`.
type CreateRouteConfig<
  TRequest extends Core.RouteRequest,
  TConfig extends Core.RouteConfig,
  THandler,
> = Omit<Core.RouteInput, 'handler' | 'request' | 'config'> & {
  request?: TRequest;
  config?: TConfig;
  handler: THandler;
};

// `THandler` is the action name of a string handler, or the middleware that wraps a function handler.
type CreatedRoute<
  TRequest extends Core.RouteRequest,
  TConfig extends Core.RouteConfig,
  THandler extends Core.HandlerReference | Core.MiddlewareHandler,
> = Omit<Core.RouteInput, 'handler' | 'request' | 'config'> & {
  request: TRequest;
  config?: TConfig;
  handler: THandler;
  /**
   * Resolves to the request values, typed from the output of the `request` schemas the route
   * declares. Takes the context of the handler, of a route middleware or of a route policy. The
   * route chain already parsed the request before the handler ran: `parseInput` returns that result
   * and does not parse a second time. Called before the route chain parse, for example from a
   * policy, it parses, and the route chain then reads that result. It rejects with a
   * `ValidationError` (400) when the request does not match. Not enumerable: route listings,
   * serialization and copies of the route do not carry it.
   *
   * Once it resolved, the content API sanitize and validate helpers accept the query keys the route
   * declares, and its JSON root body keys for a JSON request, and leave their values as they are:
   * they do not parse them a second time. This holds for the request, not for one value: the
   * helpers skip these keys in any object they receive for this request.
   */
  readonly parseInput: (ctx: ParseInputContext) => Promise<Core.ValidatedRouteInput<TRequest>>;
};

/**
 * Creates a route whose request is parsed with the route's `request` schemas, typed from the
 * schemas' output. The same schemas document the route in OpenAPI.
 *
 * The route chain parses every request to the route right before the handler, whatever the handler
 * kind: declaring `request` enforces it. A request that does not match never reaches the handler.
 * The parse runs once per request.
 *
 * - With a function handler, the handler receives the parsed request on `ctx.input`. Strapi generates
 *   no permission scope for a function handler: unless the route sets `config.auth.scope` or a
 *   policy, any logged-in users-permissions user and any full-access API token pass.
 * - With a controller action (`'api::order.order.pay'`), the route keeps the permission scope that
 *   Strapi generates from the handler name, and the action reads the parsed request, typed, with
 *   `await route.parseInput(ctx)`. It returns the result of the parse the route chain ran.
 *
 * Opt-in and additive: `ctx.params`, `ctx.query` and `ctx.request.body` keep their raw values, and
 * routes not created with this helper are not parsed.
 *
 * - `params` and `query` values arrive as strings. Coerce them in the schema: `z.coerce.number()`,
 *   `z.stringbool()` for booleans. Schemas that never accept a string, such as `z.number()`, and
 *   schemas that OpenAPI cannot document, such as `.transform()`, throw here. So do an array or
 *   object schema in `params`, a `params` key that the path has no `:name` parameter for, and a
 *   `z.file()`: uploaded files are on `ctx.request.files`, not in the body.
 * - Unknown `params` and `query` keys are stripped from the parsed request.
 * - The body schema is the one of the request media type. Another media type answers 415. Write body
 *   keys as the media type alone, such as `application/json`, and only for a media type that the
 *   `strapi::body` middleware parses: JSON, form, multipart or `text/*`. That middleware parses the
 *   bodies of POST, PUT and PATCH requests only, unless its `parsedMethods` config adds others: on
 *   another method, a body the request sends reaches the schema as `{}`.
 * - A request that does not match answers 400 with a `ValidationError`, after authentication,
 *   policies and route middlewares ran, and before the handler runs. Its `details.errors` lists the
 *   first 100 issues. Bound arrays with `.max()`: zod checks the length before it parses the items.
 *   Asynchronous refinements run.
 * - The parse uses the schemas the route declares. The params that `addQueryParams` and
 *   `addInputParams` add at registration are documented, but they are not parsed and not in the
 *   parsed request: read them from `ctx.query` and `ctx.request.body`.
 * - The parsed request is validated, not sanitized. Sanitize it before it reaches the Document
 *   Service, for example with `this.sanitizeInput` in a core controller action.
 * - Once the handler read the parsed request (`ctx.input` or `parseInput`), the content API sanitize
 *   and validate helpers accept the declared query keys, and the declared JSON root body keys when
 *   the request body is JSON, and leave their values as they are: they do not parse them a second
 *   time. They still check the params that `addQueryParams` and `addInputParams` add. The skip holds
 *   for the request, not for one value: the helpers skip these keys in any object they receive,
 *   such as an object that the action builds itself, or `body.data`, which core actions hand to
 *   `sanitizeInput`. A root key that is also in `body.data`, where no schema validated it, keeps its
 *   value there.
 * - A controller action that never calls `parseInput` hands the helpers raw values: they parse the
 *   declared keys, as on any route. A declared key then parses up to 3 times per request: in the
 *   route chain, then in each helper, such as `validateQuery` and `sanitizeQuery`.
 * - Copy a created route with a spread, `Object.assign()` or `_.cloneDeep()`. `_.merge()`,
 *   `_.defaultsDeep()` and `_.pick()` drop the parse of the route chain, which the route keeps under
 *   a symbol key: on a copy with a controller action, a request that does not match reaches the
 *   action.
 * - Import `z` from `@strapi/strapi` or `@strapi/utils`: both are the zod that Strapi parses and
 *   documents the schemas with. With pnpm, import it from `@strapi/strapi`, or add `@strapi/utils` to
 *   the app's dependencies at the version of `@strapi/strapi`.
 *
 * @example
 * // src/api/order/routes/order.ts
 * import { factories, z } from '@strapi/strapi'; // or: import { z } from '@strapi/utils';
 *
 * export const refundRoute = factories.createRoute({
 *   method: 'POST',
 *   path: '/orders/:id/refunds',
 *   request: {
 *     params: { id: z.coerce.number().int() },
 *     body: { 'application/json': z.object({ amount: z.number().positive() }) },
 *   },
 *   // A function handler gets no generated scope: reuse the permission of an existing action.
 *   config: { auth: { scope: ['api::order.order.update'] } },
 *   async handler(ctx) {
 *     const { params, body } = ctx.input; // { id: number }, { amount: number }
 *     return { orderId: params.id, amount: body.amount };
 *   },
 * });
 *
 * export const payRoute = factories.createRoute({
 *   method: 'POST',
 *   path: '/orders/:id/pay',
 *   handler: 'api::order.order.pay',
 *   request: { params: { id: z.coerce.number().int() } },
 * });
 *
 * export default { type: 'content-api', routes: [refundRoute, payRoute] };
 *
 * // src/api/order/controllers/order.ts
 * import { factories } from '@strapi/strapi';
 *
 * import { payRoute } from '../routes/order';
 *
 * export default factories.createCoreController('api::order.order', {
 *   async pay(ctx) {
 *     const { params } = await payRoute.parseInput(ctx); // { id: number }
 *   },
 * });
 */
function createRoute<
  const TRequest extends Core.RouteRequest = Record<never, never>,
  const TConfig extends Core.RouteConfig = Core.RouteConfig,
>(
  route: CreateRouteConfig<TRequest, TConfig, Core.ValidatedRouteHandler<TRequest>>
): CreatedRoute<TRequest, TConfig, Core.MiddlewareHandler>;
/**
 * Creates a route whose controller action parses the request with `await route.parseInput(ctx)`.
 * See the signature with a function handler for the rules.
 */
function createRoute<
  const TRequest extends Core.RouteRequest = Record<never, never>,
  const TConfig extends Core.RouteConfig = Core.RouteConfig,
  const THandler extends Core.HandlerReference = Core.HandlerReference,
>(route: CreateRouteConfig<TRequest, TConfig, THandler>): CreatedRoute<TRequest, TConfig, THandler>;
// The implementation takes any handler function and returns `unknown`: the overloads type the
// handler's `ctx` and `parseInput` from the route's own `request`, which one signature for every
// request cannot express. Callers only see the overloads.
function createRoute(
  route: CreateRouteConfig<
    Core.RouteRequest,
    Core.RouteConfig,
    Core.HandlerReference | ((...args: never[]) => unknown)
  >
): unknown {
  const { handler } = route;
  const request = route.request ?? {};
  const label = `createRoute ${route.method} ${route.path}`;

  if (typeof handler !== 'function' && typeof handler !== 'string') {
    throw new TypeError(`${label}: the handler must be a function or a controller action name`);
  }

  let parser: ReturnType<typeof createValidatedInputParser>;

  try {
    assertRouteRequest(request);
    assertParamsInPath(route.path, request.params);
    parser = createValidatedInputParser(request);
  } catch (error) {
    if (error instanceof Error) {
      error.message = `${label}: ${error.message}`;
    }

    throw error;
  }

  const createdRoute = { ...route, request } as CreatedRoute<
    Core.RouteRequest,
    Core.RouteConfig,
    Core.HandlerReference | Core.MiddlewareHandler
  >;

  // Built from the declared `request`. Registration replaces `createdRoute.request` to add the params
  // of `addQueryParams` and `addInputParams`: they are documented, not parsed.
  // One parse per request: the route chain parses before the handler, and the function handler
  // wrapper and `parseInput` read the same result. A failed parse stays failed. Keyed on the Koa
  // request, which a policy context shares with the Koa context.
  const parsedRequests = new WeakMap<object, Promise<ParsedRequest>>();

  const parse = (ctx: ParseInputContext) => {
    const cached = parsedRequests.get(ctx.request);

    if (cached !== undefined) {
      return cached;
    }

    const parsed = parser(ctx);
    parsedRequests.set(ctx.request, parsed);

    return parsed;
  };

  // Hands the parsed request to the handler. Only then the content API sanitizers and validators
  // skip the declared keys: an action that never reads the parsed request hands them raw values,
  // which they still parse. The JSON body keys only when the JSON schema parsed the request body: the
  // helpers read the root keys of the `application/json` schema, and a form body was not parsed
  // with it.
  const parseInput = async (ctx: ParseInputContext) => {
    const { input, mediaType } = await parse(ctx);

    if (ctx.state?.route !== undefined) {
      markRequestAsParsed(ctx.state.route, {
        query: request.query,
        body: mediaType === 'application/json' ? request.body : undefined,
      });
    }

    return input;
  };

  Object.defineProperty(createdRoute, 'parseInput', { value: parseInput, enumerable: false });
  setRouteParser(createdRoute, parse);

  if (typeof handler === 'function') {
    const validatedHandler: Core.MiddlewareHandler = async (ctx, next) => {
      ctx.input = await parseInput(ctx);

      return (handler as Core.MiddlewareHandler)(ctx, next);
    };

    Object.assign(createdRoute, { handler: validatedHandler });
  }

  return createdRoute;
}

export {
  createCoreController,
  createCoreService,
  createCoreRouter,
  createCoreValidator,
  createUploadProvider,
  createRoute,
  isCustomController,
};
