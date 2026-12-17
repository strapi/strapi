import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { loadEnvConfig } from '../env-config-loader';

describe('loadEnvConfig', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('ignores environment variables without the STRAPI__ prefix', () => {
    const config = loadEnvConfig({
      PORT: '1337',
      STRAPI_LICENSE: 'license-value',
      STRAPI_TELEMETRY_DISABLED: 'true',
      STRAPI_ADMIN_BACKEND_URL: 'https://example.com',
      NODE_ENV: 'production',
    });

    expect(config).toEqual({});
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('parses known server, admin, api, database, and features configs with canonical keys and types', () => {
    const config = loadEnvConfig({
      STRAPI__SERVER__HOST: '0.0.0.0',
      STRAPI__SERVER__PORT: '8080',
      STRAPI__SERVER__APP__KEYS: 'keyA, keyB, "keyC"',
      STRAPI__SERVER__CRON__ENABLED: 'true',
      STRAPI__SERVER__OPENAPI__CONTENT_API__ACCESS: 'public',
      STRAPI__SERVER__OPENAPI__CONTENT_API__CACHE__MAX_AGE_MS: '120000',
      STRAPI__ADMIN__API_TOKEN__SALT: 'my-salt',
      STRAPI__ADMIN__AUTH__SECRET: 'my-secret',
      STRAPI__ADMIN__AUTH__COOKIE__SAME_SITE: 'lax',
      STRAPI__ADMIN__AUTH__SESSIONS__ACCESS_TOKEN_LIFESPAN: '1800',
      STRAPI__ADMIN__WATCH_IGNORE_FILES: '["**/foo/**", "**/bar/**"]',
      STRAPI__API__REST__DEFAULT_LIMIT: '50',
      STRAPI__API__REST__WITH_COUNT: 'false',
      STRAPI__API__RESPONSES__PRIVATE_ATTRIBUTES: '_v,id,created_at',
      STRAPI__DATABASE__CONNECTION__CLIENT: 'postgres',
      STRAPI__DATABASE__CONNECTION__USE_NULL_AS_DEFAULT: 'true',
      STRAPI__DATABASE__CONNECTION__CONNECTION__PORT: '5432',
      STRAPI__DATABASE__CONNECTION__POOL__MIN: '2',
      STRAPI__DATABASE__CONNECTION__POOL__MAX: '10',
      STRAPI__FEATURES__USE_LEGACY_MEDIA_LIBRARY: 'false',
      STRAPI__FEATURES__FUTURE__EXPERIMENTAL_FIRST_PUBLISHED_AT: 'true',
      STRAPI__FEATURES__FUTURE__CUSTOM_FLAG: '1',
    });

    expect(config).toEqual({
      server: {
        host: '0.0.0.0',
        port: 8080,
        app: {
          keys: ['keyA', 'keyB', 'keyC'],
        },
        cron: {
          enabled: true,
        },
        openapi: {
          'content-api': {
            access: 'public',
            cache: {
              maxAgeMs: 120000,
            },
          },
        },
      },
      admin: {
        apiToken: {
          salt: 'my-salt',
        },
        auth: {
          secret: 'my-secret',
          cookie: {
            sameSite: 'lax',
          },
          sessions: {
            accessTokenLifespan: 1800,
          },
        },
        watchIgnoreFiles: ['**/foo/**', '**/bar/**'],
      },
      api: {
        rest: {
          defaultLimit: 50,
          withCount: false,
        },
        responses: {
          privateAttributes: ['_v', 'id', 'created_at'],
        },
      },
      database: {
        connection: {
          client: 'postgres',
          useNullAsDefault: true,
          connection: {
            port: 5432,
          },
          pool: {
            min: 2,
            max: 10,
          },
        },
      },
      features: {
        useLegacyMediaLibrary: false,
        future: {
          experimental_firstPublishedAt: true,
          customFlag: true,
        },
      },
    });
  });

  it('supports boolean-or-object branches such as server.proxy and database ssl', () => {
    const asBooleans = loadEnvConfig({
      STRAPI__SERVER__PROXY: 'true',
      STRAPI__DATABASE__CONNECTION__CONNECTION__SSL: 'false',
    });

    expect(asBooleans).toEqual({
      server: { proxy: true },
      database: { connection: { connection: { ssl: false } } },
    });

    const asObjects = loadEnvConfig({
      STRAPI__SERVER__PROXY__KOA: 'true',
      STRAPI__SERVER__PROXY__MAX_IPS_COUNT: '2',
      STRAPI__DATABASE__CONNECTION__CONNECTION__SSL__REJECT_UNAUTHORIZED: 'false',
    });

    expect(asObjects).toEqual({
      server: { proxy: { koa: true, maxIpsCount: 2 } },
      database: { connection: { connection: { ssl: { rejectUnauthorized: false } } } },
    });
  });

  it('parses stringOrNumber fields as numbers when numeric and strings otherwise', () => {
    const config = loadEnvConfig({
      STRAPI__SERVER__SOCKET: '/tmp/strapi.sock',
      STRAPI__ADMIN__AUTH__OPTIONS__EXPIRES_IN: '30d',
      STRAPI__ADMIN__FORGOT_PASSWORD__EXPIRES_IN: '3600',
    });

    expect(config).toEqual({
      server: { socket: '/tmp/strapi.sock' },
      admin: {
        auth: { options: { expiresIn: '30d' } },
        forgotPassword: { expiresIn: 3600 },
      },
    });
  });

  it('parses sameSite cookie options including booleans and null', () => {
    expect(loadEnvConfig({ STRAPI__ADMIN__AUTH__COOKIE__SAME_SITE: 'strict' })).toEqual({
      admin: { auth: { cookie: { sameSite: 'strict' } } },
    });
    expect(loadEnvConfig({ STRAPI__ADMIN__AUTH__COOKIE__SAME_SITE: 'true' })).toEqual({
      admin: { auth: { cookie: { sameSite: true } } },
    });
    expect(loadEnvConfig({ STRAPI__ADMIN__AUTH__COOKIE__SAME_SITE: 'null' })).toEqual({
      admin: { auth: { cookie: { sameSite: null } } },
    });
  });

  it('converts unknown namespaces and keys from SCREAMING_SNAKE_CASE to camelCase', () => {
    const config = loadEnvConfig({
      STRAPI__MY_CUSTOM_CONFIG__API_KEY: 'secret-123',
      STRAPI__MY_CUSTOM_CONFIG__NESTED_SECTION__RETRY_COUNT: '5',
    });

    expect(config).toEqual({
      myCustomConfig: {
        apiKey: 'secret-123',
        nestedSection: {
          retryCount: '5',
        },
      },
    });
  });

  it('normalizes plugin names under STRAPI__PLUGINS__ to kebab-case and nested config keys to camelCase', () => {
    const config = loadEnvConfig({
      STRAPI__PLUGINS__USERS_PERMISSIONS__ENABLED: 'true',
      STRAPI__PLUGINS__USERS_PERMISSIONS__CONFIG__JWT_SECRET: 'jwt-secret',
      STRAPI__PLUGINS__GRAPHQL: 'false',
    });

    expect(config).toEqual({
      plugins: {
        'users-permissions': {
          enabled: true,
          config: {
            jwtSecret: 'jwt-secret',
          },
        },
        graphql: false,
      },
    });
  });

  it('ignores restricted top-level namespaces with a warning', () => {
    const config = loadEnvConfig({
      STRAPI__UUID__VALUE: 'fake-uuid',
      STRAPI__INFO__NAME: 'override',
      STRAPI__ENVIRONMENT__MODE: 'prod',
      STRAPI__AUTO_RELOAD__ENABLED: 'true',
      STRAPI__SERVER__PORT: '1338',
    });

    expect(config).toEqual({
      server: { port: 1338 },
    });
    expect(warnSpy).toHaveBeenCalledTimes(4);
  });

  it('ignores malformed STRAPI__ variables with missing or empty segments', () => {
    const config = loadEnvConfig({
      STRAPI__: 'x',
      STRAPI__SERVER: 'x',
      STRAPI__SERVER__: 'x',
      STRAPI____PORT: '1337',
    });

    expect(config).toEqual({});
    expect(warnSpy).toHaveBeenCalledTimes(4);
  });

  it('throws clear errors on invalid typed values', () => {
    expect(() => loadEnvConfig({ STRAPI__SERVER__PORT: 'not-a-port' })).toThrow(
      /Invalid number value for environment variable STRAPI__SERVER__PORT/
    );
    expect(() => loadEnvConfig({ STRAPI__SERVER__PORT: '13.37' })).toThrow(
      /Invalid integer value for environment variable STRAPI__SERVER__PORT/
    );
    expect(() => loadEnvConfig({ STRAPI__SERVER__CRON__ENABLED: 'yes' })).toThrow(
      /Invalid boolean value for environment variable STRAPI__SERVER__CRON__ENABLED/
    );
    expect(() => loadEnvConfig({ STRAPI__ADMIN__AUTH__COOKIE__SAME_SITE: 'invalid' })).toThrow(
      /Invalid sameSite value for environment variable STRAPI__ADMIN__AUTH__COOKIE__SAME_SITE/
    );
  });

  it('throws on conflicting scalar and object paths', () => {
    expect(() =>
      loadEnvConfig({
        STRAPI__SERVER__PROXY: 'true',
        STRAPI__SERVER__PROXY__KOA: 'false',
      })
    ).toThrow(/Conflicting environment variable/);
  });
});
