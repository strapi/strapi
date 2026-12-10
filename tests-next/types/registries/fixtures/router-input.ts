// @program strapi-strict.d.ts
// A router typed `Core.RouterInput`, with strict types: its policy and middleware references are
// checked against the registries, as under `Core.RouterInputFor`. A middleware takes the
// `{ name, config }` form the runtime accepts. Relative policy names are accepted in any API or
// plugin namespace: the router type does not name its own.
import type { Core } from '@strapi/strapi';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface AppPolicies {
        'global::is-owner': { field?: string };
        'api::widget.is-member': undefined;
      }
      interface AppMiddlewares {
        'global::cache-control': { maxAge: number };
        'global::timer': undefined;
      }
    }
  }
}

const routes = {
  type: 'content-api',
  routes: [
    {
      method: 'GET',
      path: '/widgets/checked',
      handler: 'widget.find',
      config: {
        policies: [
          'global::is-owner',
          { name: 'global::is-owner', config: { field: 'owner' } },
          'is-member',
          'admin::isAuthenticatedAdmin',
        ],
        middlewares: [
          { name: 'global::cache-control', config: { maxAge: 60 } },
          'global::timer',
          { resolve: './src/middlewares/legacy', config: { enabled: true } },
          async (ctx, next) => {
            ctx.set('x-checked', 'true');
            await next();
          },
        ],
      },
    },
  ],
} satisfies Core.RouterInput;

// The loaded routes keep the object entries: narrowing out the names leaves no callable union.
for (const route of routes.routes) {
  for (const middleware of route.config.middlewares) {
    if (typeof middleware !== 'string' && typeof middleware !== 'function') {
      void middleware.config;
    }
  }
}

({
  type: 'content-api',
  routes: [
    {
      method: 'GET',
      path: '/widgets/loose',
      handler: 'widget.find',
      config: {
        // @ts-expect-error `global::does-not-exist` is not a registered policy.
        policies: ['global::does-not-exist'],
      },
    },
  ],
}) satisfies Core.RouterInput;

({
  type: 'content-api',
  routes: [
    {
      method: 'GET',
      path: '/widgets/loose',
      handler: 'widget.find',
      config: {
        // @ts-expect-error `plugin::nope.nope` is not a registered middleware.
        middlewares: [{ name: 'plugin::nope.nope', config: { action: 'x' } }],
      },
    },
  ],
}) satisfies Core.RouterInput;

({
  type: 'content-api',
  routes: [
    {
      method: 'GET',
      path: '/widgets/loose',
      handler: 'widget.find',
      config: {
        // @ts-expect-error The config of `global::cache-control` takes a number.
        middlewares: [{ name: 'global::cache-control', config: { maxAge: 'long' } }],
      },
    },
  ],
}) satisfies Core.RouterInput;

// A route typed `Core.RouteInput` is checked the same way.
({
  method: 'GET',
  path: '/locales',
  handler: 'locales.listLocales',
  // @ts-expect-error `global::unregistered` is not a registered policy.
  config: { policies: ['global::unregistered'] },
}) satisfies Core.RouteInput;

// A loaded route: `{ name, config }` entries are not callable.
declare const loaded: Core.Route;
for (const middleware of loaded.config?.middlewares ?? []) {
  if (typeof middleware !== 'string') {
    // @ts-expect-error `{ name, config }` and `{ resolve, config }` entries are not functions.
    void middleware({} as never, async () => undefined);
  }
}

// `Core.RouterInputFor`: its `type` follows the namespace, with and without strict types.
type WidgetControllers = { widget: { agenda: Core.ControllerHandler } };
const agenda = [{ method: 'GET', path: '/widgets/agenda', handler: 'widget.agenda' }] as const;
// An API router takes no `type`: Strapi always registers it as `content-api`.
({ routes: [...agenda] }) satisfies Core.RouterInputFor<WidgetControllers, 'api::widget'>;
({
  // @ts-expect-error An API router is always `content-api`: Strapi overwrites its `type`.
  type: 'admin',
  routes: [...agenda],
}) satisfies Core.RouterInputFor<WidgetControllers, 'api::widget'>;
({
  // @ts-expect-error Even `content-api`: the router takes no `type`.
  type: 'content-api',
  routes: [...agenda],
}) satisfies Core.RouterInputFor<WidgetControllers, 'api::widget'>;
// A plugin router is `admin` unless it declares `content-api`.
({ routes: [...agenda] }) satisfies Core.RouterInputFor<WidgetControllers, 'plugin::widget'>;
({
  type: 'content-api',
  routes: [...agenda],
}) satisfies Core.RouterInputFor<WidgetControllers, 'plugin::widget'>;
({
  // @ts-expect-error `type` is a router type.
  type: 'public',
  routes: [...agenda],
}) satisfies Core.RouterInputFor<WidgetControllers, 'plugin::widget'>;
// Without a namespace, `type` is optional.
({ routes: [...agenda] }) satisfies Core.RouterInputFor<WidgetControllers>;
