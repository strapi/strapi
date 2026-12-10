// @program
// A router typed `Core.RouterInput`, without strict types: develop's route config, unchanged. Any
// policy name is accepted, and a middleware is a name or an inline handler only.
import type { Core } from '@strapi/strapi';

({
  type: 'content-api',
  routes: [
    {
      method: 'GET',
      path: '/widgets/loose',
      handler: 'widget.find',
      config: {
        policies: [
          'global::does-not-exist',
          { name: 'plugin::nope.nope', config: { header: 'x' } },
        ],
        middlewares: ['plugin::nope.nope'],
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
        // @ts-expect-error Develop's `RouteConfig.middlewares` has no `{ name, config }` form.
        middlewares: [{ name: 'global::cache-control', config: { maxAge: 60 } }],
      },
    },
  ],
}) satisfies Core.RouterInput;

// A route typed `Core.RouteInput`: any policy name.
({
  method: 'GET',
  path: '/locales',
  handler: 'locales.listLocales',
  config: { policies: ['global::unregistered'] },
}) satisfies Core.RouteInput;

// `Core.RouterInputFor`: its `type` follows the namespace, as with strict types.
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
