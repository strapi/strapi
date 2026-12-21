import type { Core } from '../../src';
import type { Equal, Expect, SameValues } from './helpers';

// `Core.RouteConfig` keeps develop's `auth`: strategies by name only. `RouteConfigFor` also takes
// strategy objects.
type RouteAuthChecks = [
  Expect<
    Equal<Core.RouteConfig['auth'], false | { scope?: string[]; strategies?: string[] } | undefined>
  >,
];
declare const routeAuthChecks: RouteAuthChecks;
routeAuthChecks satisfies unknown;

// Route configs keep develop's types. Without strict types, `RouteConfigFor` is a config the core
// router action config (`factories.createCoreRouter`) also accepts, with any policy name:
// `auth.scope` is required and a policy or middleware `config` is an object, so it does not accept
// every `RouteConfig`.
type CoreRouterActionConfig = NonNullable<Core.CoreAPI.Router.CollectionTypeRouterConfig['find']>;
type RouteConfigChecks = [
  Expect<
    Equal<
      Core.RouteConfig,
      {
        prefix?: string;
        middlewares?: Array<string | Core.MiddlewareHandler>;
        policies?: Array<string | { name: string; config: unknown }>;
        auth?: false | { scope?: string[]; strategies?: string[] };
      }
    >
  >,
  Expect<Equal<Core.Route['config'], Core.RouteConfig | undefined>>,
  Expect<Equal<Core.RouteConfigFor extends CoreRouterActionConfig ? true : false, true>>,
  Expect<
    Equal<Core.RouteConfigFor<'plugin::legacy'> extends CoreRouterActionConfig ? true : false, true>
  >,
  Expect<Equal<Core.RouteConfig extends Core.RouteConfigFor ? true : false, false>>,
  Expect<
    SameValues<
      NonNullable<Core.RouteConfigFor['policies']>[number],
      string | { name: string; config: object }
    >
  >,
  Expect<Equal<Exclude<NonNullable<Core.RouteConfigFor['auth']>, false>['scope'], string[]>>,
];
declare const routeConfigChecks: RouteConfigChecks;
routeConfigChecks satisfies unknown;

// `Core.RouterInputFor` is new: its `type` follows the namespace in both modes. An API router takes
// none, a plugin router or a router without a namespace takes either router type.
type RouterInputForChecks = [
  Expect<Equal<Core.RouterInputFor<Record<string, never>>['type'], Core.RouterType | undefined>>,
  Expect<Equal<Core.RouterInputFor<Record<string, never>, 'api::article'>['type'], undefined>>,
  Expect<
    Equal<
      Core.RouterInputFor<Record<string, never>, 'plugin::reviews'>['type'],
      Core.RouterType | undefined
    >
  >,
];
declare const routerInputForChecks: RouterInputForChecks;
routerInputForChecks satisfies unknown;

// The routes of a loaded API or plugin keep develop's types: built routers, and for a plugin an
// array of routes. With strict types, they are what the module declared until Strapi registers them.
type LoadedRoutesChecks = [
  Expect<Equal<ReturnType<Core.Strapi['api']>['routes'], Record<string, Core.Router>>>,
  Expect<Equal<Core.Module['routes'], Record<string, Core.Router>>>,
  Expect<
    Equal<ReturnType<Core.Strapi['plugin']>['routes'], Core.Route[] | Record<string, Core.Router>>
  >,
  Expect<Equal<Core.Plugin['routes'], Core.Route[] | Record<string, Core.Router>>>,
  Expect<Equal<Core.Strapi['admin']['routes'], Record<string, Core.Router>>>,
];
declare const loadedRoutesChecks: LoadedRoutesChecks;
loadedRoutesChecks satisfies unknown;
