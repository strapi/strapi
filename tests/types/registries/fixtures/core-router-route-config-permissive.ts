// @program
// A route config constant typed `Core.RouteConfigFor` is accepted as a core router action config
// without strict types too, as the `satisfies` form is. Its own program. The strict variant is in
// `core-router-route-config.ts`.
import { factories, type Core } from '@strapi/strapi';

const findConfig: Core.RouteConfigFor<'api::article'> = {
  auth: { scope: ['api::article.article.find'] },
  policies: ['global::is-authenticated', { name: 'global::has-role', config: { role: 'editor' } }],
  middlewares: ['global::timer', { name: 'global::rate-limit', config: { max: 10 } }],
};
const publicConfig: Core.RouteConfigFor<'api::article'> = { auth: false };

factories.createCoreRouter('api::article.article', {
  config: { find: findConfig, findOne: publicConfig },
});
