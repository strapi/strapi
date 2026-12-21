import type { ExtendableContext, Middleware as KoaMiddleware } from 'koa';

import type { MatchFirst, Test } from '../../utils';
import type * as UID from '../../uid';

import type { Strapi } from '..';
import type { RouteConfigFor } from '../route';
import type { IsStrict } from '../strictness';

export type MiddlewareFactory = (config: any, ctx: { strapi: Strapi }) => Middleware | null;

export type Middleware = KoaMiddleware | MiddlewareFactory;

export interface PolicyContext extends ExtendableContext {
  type: string;
}

export type PolicyImplementation<TCfg = unknown> = (
  ctx: PolicyContext,
  cfg: TCfg,
  { strapi }: { strapi: Strapi }
) => boolean | undefined;

type HandlerConfig = {
  auth?: false | { scope: string[] };
  policies?: Array<string | PolicyImplementation | { name: string; config: object }>;
  middlewares?: Array<string | Middleware | { name: string; config: object }>;
};

export type Generic = {
  [method: string | number | symbol]: HandlerConfig | undefined;
};

export interface SingleTypeRouterConfig extends Generic {
  find?: HandlerConfig;
  update?: HandlerConfig;
  delete?: HandlerConfig;
}

export interface CollectionTypeRouterConfig extends Generic {
  find?: HandlerConfig;
  findOne?: HandlerConfig;
  create?: HandlerConfig;
  update?: HandlerConfig;
  delete?: HandlerConfig;
}

/**
 * The namespace of a core router's routes, e.g. `api::article` for `api::article.article`: Strapi
 * resolves the relative policy names of their configs in it.
 */
type RouterNamespace<TContentTypeUID extends UID.ContentType> =
  TContentTypeUID extends `${infer TPrefix}::${infer TName}.${string}`
    ? `${TPrefix}::${TName}`
    : never;

/**
 * The config of each core route, with strict types: the route config of {@link RouteConfigFor},
 * whose policy and middleware references are checked against their registries. `createCoreRouter`
 * (`@strapi/core`) sets `config[action]` as the config of the route it builds for `action`.
 */
type StrictRouterActionsConfig<TContentTypeUID extends UID.ContentType> = {
  [TAction in string]?: RouteConfigFor<RouterNamespace<TContentTypeUID>>;
};

export type RouterConfig<TContentTypeUID extends UID.ContentType> = {
  prefix?: string;
  // TODO Refactor when we have a controller registry
  only?: string[];
  except?: string[];
  config?: IsStrict extends true
    ? StrictRouterActionsConfig<TContentTypeUID>
    : MatchFirst<
        [
          Test<UID.IsCollectionType<TContentTypeUID>, CollectionTypeRouterConfig>,
          Test<UID.IsSingleType<TContentTypeUID>, SingleTypeRouterConfig>,
        ],
        Generic
      >;
  type?: RouterType;
};

export type RouterType = 'admin' | 'content-api';

export type Route = {
  method: string;
  path: string;
};

export type Router = {
  type: RouterType;
  prefix?: string;
  routes: Route[] | (() => Route[]);
};
