export type ScalarParserType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'stringArray'
  | 'numberArray'
  | 'booleanArray'
  | 'json'
  | 'stringOrNumber'
  | 'sameSite';

export type ConfigSchemaLeaf = {
  kind: 'leaf';
  parser: ScalarParserType;
};

export type ConfigSchemaBranch = {
  kind: 'branch';
  /**
   * Optional leaf parser for properties that accept either a primitive or a nested object
   * (e.g. `server.proxy` or `database.connection.connection.ssl`).
   */
  leafParser?: ScalarParserType;
  /**
   * Known child keys with their exact canonical JS property names.
   */
  children?: Record<string, ConfigSchemaNode>;
  /**
   * Optional fallback node applied to dynamic/unknown child keys under this branch
   * (e.g. `features.future.*` or `plugins.<plugin-name>`).
   */
  wildcard?: ConfigSchemaNode;
  /**
   * How unknown/wildcard child segments under this branch should be transformed from
   * SCREAMING_SNAKE_CASE. Defaults to `'camelCase'`.
   */
  wildcardKeyFormat?: 'camelCase' | 'kebabCase';
};

export type ConfigSchemaNode = ConfigSchemaLeaf | ConfigSchemaBranch;

const leaf = (parser: ScalarParserType): ConfigSchemaLeaf => ({ kind: 'leaf', parser });

const branch = (
  children?: Record<string, ConfigSchemaNode>,
  options?: Omit<ConfigSchemaBranch, 'kind' | 'children'>
): ConfigSchemaBranch => ({
  kind: 'branch',
  ...(children ? { children } : {}),
  ...options,
});

const openApiEndpointSchema: ConfigSchemaBranch = branch({
  access: leaf('string'),
  route: branch({
    path: leaf('string'),
  }),
  cache: branch({
    enabled: leaf('boolean'),
    maxAgeMs: leaf('integer'),
    filePath: leaf('string'),
  }),
});

const sslSchema: ConfigSchemaBranch = branch(
  {
    rejectUnauthorized: leaf('boolean'),
    key: leaf('string'),
    cert: leaf('string'),
    ca: leaf('string'),
    capath: leaf('string'),
    cipher: leaf('string'),
  },
  { leafParser: 'boolean' }
);

/**
 * Canonical configuration schema for Strapi's built-in config namespaces.
 *
 * Used by the `STRAPI__*` environment variable loader to:
 * 1. Resolve canonical JS property names (including camelCase, kebab-case, and snake_case keys)
 * 2. Parse environment variable strings into the expected runtime types
 */
export const CONFIG_SCHEMA: Record<string, ConfigSchemaBranch> = {
  server: branch({
    host: leaf('string'),
    port: leaf('integer'),
    socket: leaf('stringOrNumber'),
    emitErrors: leaf('boolean'),
    url: leaf('string'),
    absoluteUrl: leaf('string'),
    globalProxy: leaf('string'),
    app: branch({
      keys: leaf('stringArray'),
    }),
    proxy: branch(
      {
        global: leaf('string'),
        http: leaf('string'),
        https: leaf('string'),
        fetch: leaf('string'),
        koa: leaf('boolean'),
        ipHeader: leaf('string'),
        maxIpsCount: leaf('integer'),
      },
      { leafParser: 'boolean' }
    ),
    cron: branch({
      enabled: leaf('boolean'),
    }),
    dirs: branch({
      public: leaf('string'),
    }),
    logger: branch({
      config: branch({
        level: leaf('string'),
      }),
      updates: branch({
        enabled: leaf('boolean'),
      }),
      startup: branch({
        enabled: leaf('boolean'),
      }),
    }),
    transfer: branch({
      remote: branch({
        enabled: leaf('boolean'),
        assetIdleTimeoutMs: leaf('integer'),
      }),
    }),
    admin: branch({
      autoOpen: leaf('boolean'),
    }),
    openapi: branch({
      'content-api': openApiEndpointSchema,
      admin: openApiEndpointSchema,
    }),
    webhooks: branch({
      populateRelations: leaf('boolean'),
      deduplicateReleaseWebhooks: leaf('boolean'),
    }),
    http: branch({
      serverOptions: branch({
        requestTimeout: leaf('integer'),
      }),
    }),
    mcp: branch({
      enabled: leaf('boolean'),
      connectTimeoutMs: leaf('integer'),
      requestTimeoutMs: leaf('integer'),
      maxToolInputElements: leaf('integer'),
    }),
  }),

  admin: branch({
    host: leaf('string'),
    port: leaf('integer'),
    serveAdminPanel: leaf('boolean'),
    autoOpen: leaf('boolean'),
    watchIgnoreFiles: leaf('stringArray'),
    path: leaf('string'),
    absoluteUrl: leaf('string'),
    url: leaf('string'),
    apiToken: branch({
      salt: leaf('string'),
    }),
    auth: branch({
      secret: leaf('string'),
      domain: leaf('string'),
      cookie: branch({
        name: leaf('string'),
        secure: leaf('boolean'),
        domain: leaf('string'),
        path: leaf('string'),
        sameSite: leaf('sameSite'),
      }),
      sessions: branch({
        options: branch({
          algorithm: leaf('string'),
        }),
        accessTokenLifespan: leaf('number'),
        maxRefreshTokenLifespan: leaf('number'),
        idleRefreshTokenLifespan: leaf('number'),
        maxSessionLifespan: leaf('number'),
        idleSessionLifespan: leaf('number'),
      }),
      options: branch({
        expiresIn: leaf('stringOrNumber'),
      }),
    }),
    transfer: branch({
      token: branch({
        salt: leaf('string'),
      }),
    }),
    secrets: branch({
      encryptionKey: leaf('string'),
    }),
    auditLogs: branch({
      enabled: leaf('boolean'),
      retentionDays: leaf('integer'),
      exportMaxRows: leaf('integer'),
      exportPartRows: leaf('integer'),
    }),
    history: branch({
      retentionDays: leaf('integer'),
      contentApi: branch({
        enabled: leaf('boolean'),
      }),
    }),
    preview: branch({
      enabled: leaf('boolean'),
      config: branch({
        allowedOrigins: leaf('stringArray'),
      }),
    }),
    ai: branch({
      enabled: leaf('boolean'),
    }),
    forgotPassword: branch({
      emailTemplate: leaf('string'),
      from: leaf('string'),
      replyTo: leaf('string'),
      expiresIn: leaf('stringOrNumber'),
    }),
    rateLimit: branch({
      enabled: leaf('boolean'),
      interval: leaf('integer'),
      max: leaf('integer'),
      delayAfter: leaf('integer'),
      timeWait: leaf('integer'),
      prefixKey: leaf('string'),
      whitelist: leaf('string'),
      store: leaf('string'),
    }),
    firstPublishedAtField: branch({
      enabled: leaf('boolean'),
    }),
    flags: branch({
      nps: leaf('boolean'),
      promoteEE: leaf('boolean'),
      docLinks: leaf('boolean'),
    }),
  }),

  api: branch({
    responses: branch({
      privateAttributes: leaf('stringArray'),
    }),
    rest: branch({
      prefix: leaf('string'),
      port: leaf('integer'),
      defaultLimit: leaf('integer'),
      maxLimit: leaf('integer'),
      withCount: leaf('boolean'),
      strictParams: leaf('boolean'),
    }),
    documents: branch({
      strictParams: leaf('boolean'),
      strictRelations: leaf('boolean'),
    }),
  }),

  database: branch({
    connection: branch({
      client: leaf('string'),
      debug: leaf('boolean'),
      acquireConnectionTimeout: leaf('integer'),
      useNullAsDefault: leaf('boolean'),
      pool: branch({
        min: leaf('integer'),
        max: leaf('integer'),
        acquireTimeoutMillis: leaf('integer'),
        createTimeoutMillis: leaf('integer'),
        destroyTimeoutMillis: leaf('integer'),
        idleTimeoutMillis: leaf('integer'),
        reapIntervalMillis: leaf('integer'),
        createRetryIntervalMillis: leaf('integer'),
      }),
      connection: branch({
        database: leaf('string'),
        user: leaf('string'),
        password: leaf('string'),
        port: leaf('integer'),
        host: leaf('string'),
        schema: leaf('string'),
        filename: leaf('string'),
        connectionString: leaf('string'),
        timezone: leaf('string'),
        ssl: sslSchema,
      }),
    }),
    settings: branch({
      forceMigration: leaf('boolean'),
      runMigrations: leaf('boolean'),
      useTypescriptMigrations: leaf('boolean'),
      poolTimeoutDiagnostics: leaf('boolean'),
      queryTimeout: leaf('integer'),
    }),
  }),

  features: branch({
    useLegacyMediaLibrary: leaf('boolean'),
    future: branch(
      {
        experimental_firstPublishedAt: leaf('boolean'),
        unstableCustomOrder: leaf('boolean'),
        unstableMediaLibraryAssetUsage: leaf('boolean'),
      },
      { wildcard: leaf('boolean') }
    ),
  }),

  plugins: branch(undefined, {
    wildcardKeyFormat: 'kebabCase',
    wildcard: branch(
      {
        enabled: leaf('boolean'),
        resolve: leaf('string'),
        config: branch(),
      },
      { leafParser: 'boolean' }
    ),
  }),
};
