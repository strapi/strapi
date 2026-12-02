import { isBuiltRouter, routesOf } from '@strapi/utils';
import type { Route, RouteInput } from '../route';
import type {
  BuiltModuleRoutes,
  BuiltPluginRoutes,
  ModuleRoutes,
  PluginRoutes,
  Router,
} from '../router';
import type { BootstrapStrapi, Strapi } from '../strapi';
import type { Equal, Expect } from '../../../tests/helpers/assert';

declare const strapi: Strapi;
declare const loaded: BootstrapStrapi;
declare const dynamicName: string;

// V1. The view is a subtype: it goes wherever a `Core.Strapi` is expected, without a cast. Helpers
// and deferred callbacks typed `Core.Strapi` accept it.
const asStrapi: Strapi = loaded;
asStrapi satisfies Strapi;
const helper = (app: Strapi) => app.config.get('server.port');
helper(loaded);

// V2. The reverse needs a cast: before routing, `Core.Strapi` holds declared routers. Core casts once
// where it calls the bootstrap functions.
// @ts-expect-error `routes` of `Core.Strapi` may hold factories and declared routes
const asView: BootstrapStrapi = strapi;
asView satisfies unknown;

// V3. Only `routes` changes: plugins and APIs hold the routers Strapi built.
declare const viewRoutes: [
  Expect<Equal<ReturnType<typeof loaded.plugin<'i18n'>>['routes'], BuiltPluginRoutes>>,
  Expect<Equal<(typeof loaded.plugins)[string]['routes'], BuiltPluginRoutes>>,
  Expect<Equal<ReturnType<typeof loaded.api<'article'>>['routes'], BuiltModuleRoutes>>,
  Expect<Equal<(typeof loaded.apis)[string]['routes'], BuiltModuleRoutes>>,
  // Before routing, and on `Core.Strapi`, they stay the union of both phases.
  Expect<Equal<ReturnType<typeof strapi.plugin<'i18n'>>['routes'], PluginRoutes>>,
  Expect<Equal<ReturnType<typeof strapi.api<'article'>>['routes'], ModuleRoutes>>,
];
viewRoutes satisfies unknown;

// V4. Arrays stay arrays: a plugin may declare one array of routes, an API router file too.
const i18n = loaded.plugin('i18n');
// @ts-expect-error `routes` may be an array of routes
i18n.routes['content-api'].routes satisfies Route[];
if (Array.isArray(i18n.routes) === false) {
  // No factory left: no `isBuiltRouter` or `routesOf` needed, `info` and `type` are set.
  const router = i18n.routes['content-api'];
  router satisfies Router;
  router.type satisfies 'admin' | 'content-api';
  router.routes[0].info satisfies { pluginName?: string };
  // The readers of `@strapi/utils` still accept built routers.
  routesOf(router) satisfies Route[];
  isBuiltRouter(router) satisfies boolean;
}
const article = loaded.api('article');
for (const entry of Object.values(article.routes)) {
  // @ts-expect-error an API router file may export an array of routes
  entry.routes satisfies Route[];
  routesOf(entry) satisfies Route[];
}

// V5. A dead factory branch: code written for `Core.Strapi` that handles factories still compiles,
// the branch is `never`.
const dynamicPlugin = loaded.plugin(dynamicName);
if (Array.isArray(dynamicPlugin.routes) === false) {
  for (const router of Object.values(dynamicPlugin.routes)) {
    if (typeof router === 'function') {
      router satisfies never;
    }
  }
}

// V6. Every other member keeps its type.
declare const unchanged: [
  Expect<Equal<BootstrapStrapi['db'], Strapi['db']>>,
  Expect<Equal<BootstrapStrapi['documents'], Strapi['documents']>>,
  Expect<Equal<BootstrapStrapi['server'], Strapi['server']>>,
  Expect<Equal<BootstrapStrapi['contentAPI'], Strapi['contentAPI']>>,
  Expect<Equal<BootstrapStrapi['admin'], Strapi['admin']>>,
  Expect<
    Equal<
      ReturnType<ReturnType<typeof loaded.plugin<'i18n'>>['service']>,
      ReturnType<ReturnType<typeof strapi.plugin<'i18n'>>['service']>
    >
  >,
];
unchanged satisfies unknown;

// V7. Late pushes compile: the view cannot tell a route pushed after routing, which has no `info`
// and is never served.
declare const late: RouteInput;
if (Array.isArray(i18n.routes) === false) {
  // @ts-expect-error a pushed route must carry `info`, which only routing sets
  i18n.routes['content-api'].routes.push(late);
  i18n.routes['content-api'].routes.push({ ...late, info: {} });
}
