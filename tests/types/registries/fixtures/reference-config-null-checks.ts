// Policy and middleware references with a required config, compiled with and without
// `strictNullChecks`. The runtime passes `{}` to a policy or middleware referenced without config,
// by name alone or as `{ name }`, so only a config that accepts `{}` or `undefined` may be left out.
import type { Core } from '@strapi/strapi';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface AppPolicies {
        'global::needs-header': { header: string };
        'global::optional-header': { header?: string };
        'global::no-config': undefined;
      }
      interface AppMiddlewares {
        'global::mw-needs-option': { option: string };
        'global::mw-optional': { option?: string };
        'global::mw-no-config': undefined;
      }
    }
  }
}

type Controllers = { ping: { index: Core.ControllerHandler } };

[
  {
    method: 'GET',
    path: '/ping',
    handler: 'ping.index',
    config: {
      // The runtime passes `{}` to the optional and no-config policies, and the given config to the
      // required one.
      policies: [
        'global::optional-header',
        { name: 'global::optional-header' },
        'global::no-config',
        { name: 'global::needs-header', config: { header: 'x-api-key' } },
      ],
      // Same for middlewares: `{}` without config, the given config otherwise.
      middlewares: [
        'global::mw-optional',
        { name: 'global::mw-optional' },
        'global::mw-no-config',
        { name: 'global::mw-needs-option', config: { option: 'x' } },
      ],
    },
  },
] satisfies Core.RouteInputFor<Controllers, 'api::ping'>[];

[
  {
    method: 'GET',
    path: '/a',
    handler: 'ping.index',
    // @ts-expect-error The runtime would pass `{}` to a policy whose config requires `header`.
    config: { policies: ['global::needs-header'] },
  },
] satisfies Core.RouteInputFor<Controllers, 'api::ping'>[];
[
  {
    method: 'GET',
    path: '/a',
    handler: 'ping.index',
    // @ts-expect-error The `{ name }` form passes `{}` too: the required config cannot be left out.
    config: { policies: [{ name: 'global::needs-header' }] },
  },
] satisfies Core.RouteInputFor<Controllers, 'api::ping'>[];
[
  {
    method: 'GET',
    path: '/a',
    handler: 'ping.index',
    // @ts-expect-error The runtime would pass `{}` to a middleware whose config requires `option`.
    config: { middlewares: ['global::mw-needs-option'] },
  },
] satisfies Core.RouteInputFor<Controllers, 'api::ping'>[];
[
  {
    method: 'GET',
    path: '/a',
    handler: 'ping.index',
    // @ts-expect-error The `{ name }` form passes `{}` too: the required config cannot be left out.
    config: { middlewares: [{ name: 'global::mw-needs-option' }] },
  },
] satisfies Core.RouteInputFor<Controllers, 'api::ping'>[];
// @ts-expect-error A `config/middlewares.ts` entry by name alone gets `{}`: the config is required.
['global::mw-needs-option'] satisfies Core.Config.Middlewares;
