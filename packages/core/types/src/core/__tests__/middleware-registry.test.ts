import type * as Core from '..';
import type { ControllerHandler } from '../controller';
import type { MiddlewareFactory, MiddlewareHandler } from '../middleware';
import type { ModuleOf } from '../module';
import type { Plugin } from '../plugin';
import type { RouteConfigFor, RouteInput } from '../route';
import type { RouterInputFor } from '../router';
import type { Strapi as StrapiInstance } from '../strapi';
import type { TypeArgumentOnRegisteredName } from '../strictness';
import type { Equal, Expect } from '../../../tests/helpers/assert';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface PackageMiddlewares {
        'strapi::middlewareLab': undefined;
        'plugin::middleware-lab.cache': { ttl: number };
        'plugin::middleware-lab.compress': { level?: number };
        'plugin::middleware-lab.limit': { max: number } | undefined;
        'api::middleware-lab.audit': { channel: string };
        'admin::middlewareLab': unknown;
      }

      interface AppMiddlewares {
        'plugin::middleware-lab.cache': { maxAge: number };
      }
    }
  }
}

const controllers = { items: {} as { list: ControllerHandler } } as const;

type LabRouter = RouterInputFor<typeof controllers, 'plugin::middleware-lab'>;

declare const inline: MiddlewareHandler;

// Registered middlewares are accepted, by name when their config is optional. Runtime passes `{}` to
// the factory without a config, so a config whose fields are all optional is optional too.
({
  type: 'admin',
  routes: [
    {
      method: 'GET',
      path: '/items',
      handler: 'items.list',
      config: {
        middlewares: [
          'strapi::middlewareLab',
          'plugin::middleware-lab.compress',
          'plugin::middleware-lab.limit',
          'admin::middlewareLab',
          { name: 'plugin::middleware-lab.compress' },
          { name: 'plugin::middleware-lab.compress', config: { level: 9 } },
          { name: 'plugin::middleware-lab.cache', config: { maxAge: 60 } },
          { name: 'api::middleware-lab.audit', config: { channel: 'logs' } },
          { name: 'admin::middlewareLab', config: 'anything' },
          inline,
          { resolve: './src/custom-middleware', config: { anything: true } },
          { resolve: 'koa-custom' },
        ],
      },
    },
  ],
}) satisfies LabRouter;

({
  // @ts-expect-error A middleware whose config is required cannot be referenced by name alone.
  middlewares: ['api::middleware-lab.audit'],
}) satisfies RouteConfigFor;
({
  // @ts-expect-error A required config cannot be omitted from `{ name }` either.
  middlewares: [{ name: 'api::middleware-lab.audit' }],
}) satisfies RouteConfigFor;
({
  // @ts-expect-error The config is checked against the registered contract.
  middlewares: [{ name: 'plugin::middleware-lab.compress', config: { level: 'max' } }],
}) satisfies RouteConfigFor;
({
  // @ts-expect-error The application override replaces the default config contract.
  middlewares: [{ name: 'plugin::middleware-lab.cache', config: { ttl: 60 } }],
}) satisfies RouteConfigFor;
({
  // @ts-expect-error Once any middleware is registered, unregistered middlewares are rejected.
  middlewares: ['global::unregistered'],
}) satisfies RouteConfigFor;
({
  // @ts-expect-error Unregistered middlewares are rejected in the `{ name, config }` form too.
  middlewares: [{ name: 'global::unregistered', config: {} }],
}) satisfies RouteConfigFor;
({
  // @ts-expect-error Runtime resolves middleware names exactly, without the route namespace.
  middlewares: ['compress'],
}) satisfies RouteConfigFor<'plugin::middleware-lab'>;

// A route typed `RouteInput` checks its middleware names too.
({
  method: 'GET',
  path: '/items',
  handler: 'items.list',
  // @ts-expect-error `global::unregistered` is not a registered middleware.
  config: { middlewares: ['global::unregistered', inline] },
}) satisfies RouteInput;
({
  method: 'GET',
  path: '/items',
  handler: 'items.list',
  config: {
    middlewares: [{ name: 'plugin::middleware-lab.compress', config: { level: 1 } }, inline],
  },
}) satisfies RouteInput;

declare const strapi: StrapiInstance;
declare const dynamicName: string;
declare const patternName: `plugin::middleware-lab.${string}`;
type LabFactory = MiddlewareFactory<{ custom: true }>;

// Middleware lookups resolve registered names to a factory that receives their config contract,
// like `strapi.middlewares`. `strapi.middleware` takes full names, plugin lookups relative names.
const cache = strapi.middleware('plugin::middleware-lab.cache');
const coreMiddleware = strapi.middleware('strapi::middlewareLab');
const pluginCache = strapi.plugin('middleware-lab').middleware('cache');
const pluginLimit = strapi.plugin('middleware-lab').middleware('limit');
// Unregistered literal names, relative names in `strapi.middleware`, and dynamic names resolve to `unknown`.
const unregistered = strapi.middleware('global::unregistered');
const relative = strapi.middleware('cache');
const dynamic = strapi.middleware(dynamicName);
const pattern = strapi.middleware(patternName);
const pluginUnregistered = strapi.plugin('middleware-lab').middleware('unregistered');
const pluginFullName = strapi.plugin('middleware-lab').middleware('plugin::middleware-lab.cache');
const pluginDynamic = strapi.plugin('middleware-lab').middleware(dynamicName);
const legacyPlugin: Plugin = strapi.plugin('middleware-lab');
const legacyPluginMiddleware = legacyPlugin.middleware('cache');
// An explicit type argument applies to names without a registered contract, and is refused for
// registered names: the result names the registered name.
const explicit = strapi.middleware<LabFactory>('global::unregistered');
const explicitRegistered = strapi.middleware<LabFactory>('plugin::middleware-lab.cache');
const pluginExplicit = strapi.plugin('middleware-lab').middleware<LabFactory>('unregistered');
declare const lookupChecks: [
  Expect<Equal<typeof cache, MiddlewareFactory<{ maxAge: number }>>>,
  Expect<Equal<typeof coreMiddleware, MiddlewareFactory<undefined>>>,
  Expect<Equal<typeof pluginCache, MiddlewareFactory<{ maxAge: number }>>>,
  Expect<Equal<typeof pluginLimit, MiddlewareFactory<{ max: number } | undefined>>>,
  Expect<Equal<typeof unregistered, unknown>>,
  Expect<Equal<typeof relative, unknown>>,
  Expect<Equal<typeof dynamic, unknown>>,
  Expect<Equal<typeof pattern, unknown>>,
  Expect<Equal<typeof pluginUnregistered, unknown>>,
  Expect<Equal<typeof pluginFullName, unknown>>,
  Expect<Equal<typeof pluginDynamic, unknown>>,
  Expect<Equal<typeof legacyPluginMiddleware, unknown>>,
  Expect<Equal<typeof explicit, LabFactory>>,
  Expect<
    Equal<typeof explicitRegistered, TypeArgumentOnRegisteredName<'plugin::middleware-lab.cache'>>
  >,
  Expect<Equal<typeof pluginExplicit, LabFactory>>,
];
lookupChecks satisfies unknown;

// @ts-expect-error `T` is not inferred from the annotation.
const contextual: LabFactory = strapi.middleware('global::unregistered');
contextual satisfies unknown;

// API module lookups resolve relative names, i.e. `api::<api>.<name>`, like plugin lookups.
const apiAudit = strapi.api('middleware-lab').middleware('audit');
const apiUnregistered = strapi.api('middleware-lab').middleware('unregistered');
const apiExplicit = strapi.api('middleware-lab').middleware<LabFactory>('unregistered');
declare const apiLookupChecks: [
  Expect<Equal<typeof apiAudit, MiddlewareFactory<{ channel: string }>>>,
  Expect<Equal<typeof apiAudit, ModuleOf<'api::middleware-lab'>['middlewares']['audit']>>,
  Expect<Equal<typeof apiUnregistered, unknown>>,
  Expect<Equal<typeof apiExplicit, LabFactory>>,
];
apiLookupChecks satisfies unknown;

// Maps resolve registered keys to their factory, other keys to a middleware whose config is `unknown`.
const mappedCache = strapi.middlewares['plugin::middleware-lab.cache'];
const mappedDynamic = strapi.middlewares[dynamicName];
const mappedPluginCache = strapi.plugin('middleware-lab').middlewares.cache;
const mappedPluginOther = strapi.plugin('middleware-lab').middlewares.other;
const mappedApiOther = strapi.api('middleware-lab').middlewares.other;
const mappedAdminOther = strapi.admin.middlewares.other;
declare const mapChecks: [
  Expect<Equal<typeof mappedCache, MiddlewareFactory<{ maxAge: number }>>>,
  Expect<Equal<typeof mappedDynamic, MiddlewareFactory<unknown>>>,
  Expect<Equal<typeof mappedPluginCache, MiddlewareFactory<{ maxAge: number }>>>,
  Expect<Equal<typeof mappedPluginOther, MiddlewareHandler | MiddlewareFactory<unknown>>>,
  Expect<Equal<typeof mappedApiOther, MiddlewareHandler | MiddlewareFactory<unknown>>>,
  Expect<Equal<typeof mappedAdminOther, MiddlewareHandler | MiddlewareFactory<unknown>>>,
];
mapChecks satisfies unknown;
// A middleware without a config contract still accepts any config.
mappedDynamic({ anything: true }, { strapi });
// @ts-expect-error Registered factories receive their config contract.
cache({ ttl: 1 }, { strapi });

// The global middlewares config accepts names and config objects, not handlers: runtime rejects
// them when Strapi starts. Registered names are checked against their config contract; unregistered
// names are open only for `plugin::*` names, and `resolve` entries are open.
const middlewaresConfig: Core.Config.Middlewares = [
  'strapi::middlewareLab',
  'plugin::middleware-lab.compress',
  { name: 'plugin::middleware-lab.cache', config: { maxAge: 1 } },
  { name: 'api::middleware-lab.audit', config: { channel: 'audit' } },
  'admin::middlewareLab',
  { name: 'admin::middlewareLab', config: { anything: true } },
  'plugin::unregistered-lab.timer',
  { name: 'plugin::unregistered-lab.timer', config: { anything: true } },
  { resolve: './src/middlewares/custom' },
];
middlewaresConfig satisfies unknown;
const handlerConfig: Core.Config.Middlewares = [
  // @ts-expect-error A handler function is not a valid global middleware entry.
  async (_ctx: unknown, next: () => unknown) => next(),
];
handlerConfig satisfies unknown;
[
  // @ts-expect-error A required config cannot be left out.
  'api::middleware-lab.audit',
] satisfies Core.Config.Middlewares;
[
  // @ts-expect-error The config is checked against the registered contract.
  { name: 'api::middleware-lab.audit', config: { channel: 1 } },
] satisfies Core.Config.Middlewares;
[
  // @ts-expect-error Unregistered names outside `plugin::*` are rejected.
  'strapi::logger',
] satisfies Core.Config.Middlewares;
