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
