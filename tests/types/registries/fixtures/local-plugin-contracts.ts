// Strict mode with generated `policies.ts` and `middlewares.ts`, written by the consumer test from
// `app/src`. Type generation never reads a plugin's code, so a local plugin (`src/plugins/*`)
// declares its policies and middlewares itself, as any package does, and router configs then
// check their names and configs. Typos in the plugin or the name part stay rejected.
// eslint-disable-next-line import/no-extraneous-dependencies
import { factories, type Core } from '@strapi/strapi';

// What `src/plugins/reviews/server/src/policies/has-header.ts` and its siblings export.
declare const hasHeader: (
  ctx: Core.PolicyContext,
  config: { header?: string },
  opts: { strapi: Core.Strapi }
) => boolean;
declare const isModerator: (
  ctx: Core.PolicyContext,
  config: { roles: string[] },
  opts: { strapi: Core.Strapi }
) => boolean;
declare const timer: (config: undefined, ctx: { strapi: Core.Strapi }) => Core.MiddlewareHandler;
declare const rateLimit: (
  config: { max: number },
  ctx: { strapi: Core.Strapi }
) => Core.MiddlewareHandler;

// The local plugin `reviews` declares its contracts in `server/src/types/index.ts`, like a
// published plugin, and `types/generated/plugins.d.ts` imports its built server declaration (see
// the plugins generator tests). The config is the policy handler's second parameter and the
// middleware factory's first parameter.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface PackagePolicies {
        'plugin::reviews.has-header': Parameters<typeof hasHeader>[1];
        'plugin::reviews.is-moderator': Parameters<typeof isModerator>[1];
      }
      interface PackageMiddlewares {
        'plugin::reviews.timer': Parameters<typeof timer>[0];
        'plugin::reviews.rate-limit': Parameters<typeof rateLimit>[0];
      }
      // The application declares the names it adds to a plugin it does not own, such as a policy
      // added to the `ratings` plugin through `src/extensions`.
      interface AppPolicies {
        'plugin::ratings.is-rater': undefined;
      }
      interface AppMiddlewares {
        'plugin::ratings.audit': { level?: 'info' | 'warn' };
      }
    }
  }
}

// Declared names are accepted, and so are their configs.
factories.createCoreRouter('api::article.article', {
  config: {
    find: {
      policies: [
        'plugin::reviews.has-header',
        { name: 'plugin::reviews.has-header', config: { header: 'x-api-key' } },
        { name: 'plugin::reviews.is-moderator', config: { roles: ['editor'] } },
        'plugin::ratings.is-rater',
        // Application and bundled package policies stay accepted next to them.
        { name: 'global::isOwner', config: { field: 'author' } },
        'admin::isAuthenticatedAdmin',
      ],
      middlewares: [
        'plugin::reviews.timer',
        { name: 'plugin::reviews.rate-limit', config: { max: 10 } },
        'plugin::ratings.audit',
        { name: 'plugin::ratings.audit', config: { level: 'warn' } },
        'global::timer',
        // An inline handler keeps its typed context next to them.
        (ctx, next) => {
          ctx.status satisfies number;
          return next();
        },
      ],
    },
  },
});

// A route of the plugin's own router resolves relative policy names in the plugin.
({
  policies: ['has-header', { name: 'is-moderator', config: { roles: ['editor'] } }],
}) satisfies Core.RouteConfigFor<'plugin::reviews'>;
({
  // @ts-expect-error A relative name is a typo when the plugin declares no such policy.
  policies: ['has-headr'],
}) satisfies Core.RouteConfigFor<'plugin::reviews'>;
({
  // @ts-expect-error Middlewares resolve exact names only, never relative ones.
  middlewares: ['timer'],
}) satisfies Core.RouteConfigFor<'plugin::reviews'>;

// Typed routes check the same names.
type Controllers = { article: { find: Core.ControllerHandler } };
({
  type: 'content-api',
  routes: [
    {
      method: 'GET',
      path: '/articles',
      handler: 'article.find',
      config: {
        policies: ['plugin::reviews.has-header', 'plugin::ratings.is-rater'],
        middlewares: [{ name: 'plugin::reviews.rate-limit', config: { max: 10 } }],
      },
    },
  ],
}) satisfies Core.RouterInputFor<Controllers, 'api::article'>;

// A typo in the plugin part is rejected.
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error `review` is not a plugin with this policy.
  config: { find: { policies: ['plugin::review.has-header'] } },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error A typo in the name of a bundled plugin, as in the QA report.
  config: { find: { policies: ['plugin::content-manger.hasPermissions'] } },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error `reveiws` is not a plugin with this middleware.
  config: { find: { middlewares: ['plugin::reveiws.timer'] } },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error Plugin names are case-sensitive.
  config: { find: { middlewares: [{ name: 'plugin::Reviews.rate-limit', config: { max: 10 } }] } },
});

// A typo in the name part is rejected.
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error The plugin declares no `has-headr` policy.
  config: { find: { policies: ['plugin::reviews.has-headr'] } },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error The plugin declares no `timr` middleware.
  config: { find: { middlewares: ['plugin::reviews.timr'] } },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error The application declares no `is-ratr` policy for `ratings`.
  config: { find: { policies: ['plugin::ratings.is-ratr'] } },
});

// The config is checked against the declared contract.
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error A required config cannot be left out.
  config: { find: { policies: ['plugin::reviews.is-moderator'] } },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error The policy config is checked.
  config: { find: { policies: [{ name: 'plugin::reviews.has-header', config: { header: 1 } }] } },
});
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error A required middleware config cannot be left out.
  config: { find: { middlewares: ['plugin::reviews.rate-limit'] } },
});
factories.createCoreRouter('api::article.article', {
  config: {
    // @ts-expect-error The middleware config is checked.
    find: { middlewares: [{ name: 'plugin::reviews.rate-limit', config: { max: '10' } }] },
  },
});
factories.createCoreRouter('api::article.article', {
  config: {
    // @ts-expect-error The config of an application declaration is checked too.
    find: { middlewares: [{ name: 'plugin::ratings.audit', config: { level: 'debug' } }] },
  },
});

// Undeclared names of a plugin stay rejected, even when the runtime would resolve them.
factories.createCoreRouter('api::article.article', {
  // @ts-expect-error The `ratings` plugin has a `can-rate` policy at runtime, nobody declares it.
  config: { find: { policies: ['plugin::ratings.can-rate'] } },
});
