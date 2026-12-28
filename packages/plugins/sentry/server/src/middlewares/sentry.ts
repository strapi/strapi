import type { Core } from '@strapi/strapi';
import type * as Sentry from '@sentry/node';
import type createSentryService from '../services/sentry';

/**
 * Programmatic sentry middleware. We do not want to expose it in the plugin
 */
export default ({ strapi }: { strapi: Core.Strapi }) => {
  const sentryService: ReturnType<typeof createSentryService> = strapi
    .plugin('sentry')
    .service('sentry');
  sentryService.init();
  const sentry = sentryService.getInstance();

  if (!sentry) {
    // initialization failed
    return;
  }

  strapi.server.use(async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      if (error instanceof Error) {
        sentryService.sendError(error, (scope: Sentry.Scope) => {
          // Add the request's method and path, not its body, headers, cookies or query string
          scope.addEventProcessor((event) => ({
            ...event,
            request: { ...event.request, method: ctx.method, url: `${ctx.origin}${ctx.path}` },
          }));

          // Manually add transaction name
          scope.setTag('transaction', `${ctx.method} ${ctx._matchedRoute}`);
          // Manually add Strapi version
          scope.setTag('strapi_version', strapi.config.get<string>('info.strapi'));
          scope.setTag('method', ctx.method);
        });
      }

      throw error;
    }
  });
};
