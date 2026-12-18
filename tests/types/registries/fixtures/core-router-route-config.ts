// @program strapi-strict.d.ts
// A route config constant typed `Core.RouteConfigFor` is accepted as a core router action config
// with strict types. The variant without strict types is in `core-router-route-config-permissive.ts`.
import { factories, type Core } from '@strapi/strapi';

const findConfig: Core.RouteConfigFor<'api::article'> = {
  auth: { scope: ['api::article.article.find'] },
};
const publicConfig: Core.RouteConfigFor<'api::article'> = { auth: false };

factories.createCoreRouter('api::article.article', {
  config: { find: findConfig, findOne: publicConfig },
});
