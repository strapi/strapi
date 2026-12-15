import { defaultsDeep, mergeWith } from 'lodash';
import helmet, { KoaHelmet } from 'koa-helmet';
import { CSP_DEFAULTS } from '@strapi/utils';

import type { Core } from '@strapi/types';

export type Config = NonNullable<Parameters<KoaHelmet>[0]>;

const defaults: Config = {
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  crossOriginResourcePolicy: false,
  originAgentCluster: false,
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      ...CSP_DEFAULTS,
      upgradeInsecureRequests: null,
    },
  },
  xssFilter: false,
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
  },
  frameguard: {
    action: 'sameorigin',
  },
};

const mergeConfig = (existingConfig: Config, newConfig: Config) => {
  return mergeWith({}, existingConfig, newConfig, (obj, src) =>
    Array.isArray(obj) && Array.isArray(src) ? Array.from(new Set(obj.concat(src))) : undefined
  );
};

export const security: Core.MiddlewareFactory<Config> =
  (config, { strapi }) =>
  (ctx, next) => {
    let helmetConfig: Config = defaultsDeep({}, config, defaults);
    const specialPaths = ['/documentation'];

    const directives: {
      'script-src': string[];
      'img-src': string[];
      'manifest-src': string[];
      'frame-src': string[];
    } = {
      'script-src': ["'self'", "'unsafe-inline'", 'cdn.jsdelivr.net'],
      'img-src': ["'self'", 'data:', 'cdn.jsdelivr.net', 'strapi.io'],
      'manifest-src': [],
      'frame-src': [],
    };

    // if graphql playground is enabled, add provider-supplied CSP exceptions
    if (strapi.plugin('graphql')?.service('utils').playground.isEnabled()) {
      const gqlPlugin = strapi.plugin('graphql') as unknown as {
        config: (key: string) => string;
        provider?: { getCspDirectives?: () => Record<string, string[]> };
      };
      specialPaths.push(gqlPlugin.config('endpoint'));

      // Transitional v5 fallback: when @strapi/plugin-graphql does not expose a provider yet,
      // preserve Apollo Sandbox CDN directives until the plugin switches to the provider contract.
      const providerDirectives = gqlPlugin.provider
        ? (gqlPlugin.provider.getCspDirectives?.() ?? {})
        : {
            'script-src': ["https: 'unsafe-inline'"],
            'img-src': ['https://apollo-server-landing-page.cdn.apollographql.com'],
            'manifest-src': ["'self'", 'https://apollo-server-landing-page.cdn.apollographql.com'],
            'frame-src': ["'self'", 'https://sandbox.embed.apollographql.com'],
          };
      for (const [directive, values] of Object.entries(providerDirectives)) {
        const record = directives as Record<string, string[]>;
        if (!Array.isArray(record[directive])) {
          record[directive] = [];
        }
        for (const value of values) {
          if (!record[directive].includes(value)) {
            record[directive].push(value);
          }
        }
      }
    }

    // TODO: we shouldn't combine playground exceptions with documentation for all routes, we should first check the path and then return exceptions specific to that
    if (ctx.method === 'GET' && specialPaths.some((str) => ctx.path.startsWith(str))) {
      helmetConfig = mergeConfig(helmetConfig, {
        crossOriginEmbedderPolicy: false, // TODO: only use this for graphql playground
        contentSecurityPolicy: {
          directives,
        },
      });
    }

    /**
     * These are for vite's watch mode so it can accurately
     * connect to the HMR websocket & reconnect on failure
     * or when the server restarts.
     *
     * It only applies in development, and only on GET requests
     * that are part of the admin route.
     */

    if (
      ['development', 'test'].includes(process.env.NODE_ENV ?? '') &&
      ctx.method === 'GET' &&
      ctx.path.startsWith(strapi.config.get('admin.path'))
    ) {
      helmetConfig = mergeConfig(helmetConfig, {
        contentSecurityPolicy: {
          directives: {
            'script-src': ["'self'", "'unsafe-inline'"],
            'connect-src': ["'self'", 'http:', 'https:', 'ws:'],
          },
        },
      });
    }

    return helmet(helmetConfig)(ctx, next);
  };
