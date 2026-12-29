import type { Core } from '@strapi/strapi';
import * as Sentry from '@sentry/node';
import type { SentryService } from '../types/services';
import type { SentryConfig } from '../types/config';

const createSentryService = (strapi: Core.Strapi) => {
  let isReady = false;
  let instance: typeof Sentry | null = null;

  // Retrieve user config and merge it with the default one
  const config = strapi.config.get<SentryConfig>('plugin::sentry');

  return {
    /**
     * Initialize Sentry service
     */
    init() {
      // Make sure there isn't a Sentry instance already running
      if (instance != null) {
        return this;
      }

      // Don't init Sentry if no DSN was provided
      if (!config.dsn) {
        strapi.log.info('@strapi/plugin-sentry is disabled because no Sentry DSN was provided');
        return this;
      }

      try {
        Sentry.init({
          dsn: config.dsn,
          environment: strapi.config.get('environment'),
          ...config.init,
        });

        // Store the successfully initialized Sentry instance
        instance = Sentry;
        isReady = true;
      } catch {
        strapi.log.warn('Could not set up Sentry, make sure you entered a valid DSN');
      }

      return this;
    },

    /**
     * Expose Sentry instance through a getter
     */
    getInstance() {
      return instance;
    },

    /**
     * Higher level method to send exception events to Sentry
     */
    sendError(error: Error, configureScope?: (scope: Sentry.Scope) => void) {
      // Make sure Sentry is ready
      if (!isReady || !instance) {
        strapi.log.warn("Sentry wasn't properly initialized, cannot send event");
        return;
      }

      instance.withScope((scope) => {
        // Configure the Sentry scope using the provided callback
        if (configureScope && config.sendMetadata) {
          configureScope(scope);
        }

        // Actually send the Error to Sentry
        instance?.captureException(error);
      });
    },
  };
};

// Checked here rather than with `satisfies` on the literal, which would type `this` and change the
// published `init()` return type from develop's `any`.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type Implementation = Core.Assert<
  ReturnType<typeof createSentryService> extends SentryService ? true : false
>;

export default ({ strapi }: { strapi: Core.Strapi }) => createSentryService(strapi);
