// eslint-disable-next-line @typescript-eslint/no-namespace
export namespace Database {
  export type ClientKind = 'mysql' | 'postgres' | 'sqlite';
}

type SSLConfig = {
  rejectUnauthorized?: boolean;
  key?: string;
  cert?: string;
  ca?: string;
  capath?: string;
  cipher?: string;
};

type PoolConfig = {
  min?: number;
  max?: number;
  acquireTimeoutMillis?: number;
  createTimeoutMillis?: number;
  destroyTimeoutMillis?: number;
  idleTimeoutMillis?: number;
  reapIntervalMillis?: number;
  createRetryIntervalMillis?: number;
  // Todo: add types for these callbacks
  afterCreate?: (conn: unknown, done: (err?: Error, conn?: unknown) => void) => void;
};

type SharedConnection = {
  database: string;
  user: string;
  password: string;
  port: number;
  host: string;
  ssl?: SSLConfig | boolean;
  connectionString?: string;
  timezone?: string;
};

type Connection<TClient extends Database.ClientKind> = {
  mysql: SharedConnection;
  postgres: SharedConnection & { schema?: string };
  sqlite: { filename: string };
}[TClient] & { [key: string]: unknown };

type SharedDatabaseConnection<TClient extends Database.ClientKind> = {
  client: TClient;
  connection:
    Connection<TClient> | (() => Promise<Connection<TClient>>) | (() => Connection<TClient>);
  debug?: boolean;
  pool?: PoolConfig;
  acquireConnectionTimeout?: number;
};

type DatabaseConnection<TClient extends Database.ClientKind> = {
  mysql: SharedDatabaseConnection<'mysql'>;
  postgres: SharedDatabaseConnection<'postgres'>;
  sqlite: SharedDatabaseConnection<'sqlite'> & { useNullAsDefault?: boolean };
}[TClient] & { [key: string]: unknown };

/**
 * Input type, what applications write in `config/database.ts`.
 * Resolved contract, what `strapi.config.get('database')` returns: `ResolvedConfig.Database` in `@strapi/core`.
 */
export interface Database<TClient extends Database.ClientKind = Database.ClientKind> {
  connection: DatabaseConnection<TClient>;
  settings?: {
    forceMigration?: boolean;
    runMigrations?: boolean;
    useTypescriptMigrations?: boolean;
    /**
     * Enable a distributed database lock around schema sync and migrations so concurrent Strapi
     * instances serialize startup migrations. Disabled by default (`false`).
     *
     * Pass `true` to enable with defaults, or an object to configure `enabled`, `allowUnlocked`,
     * and `timeoutMs`.
     */
    migrationLock?:
      | boolean
      | {
          enabled?: boolean;
          allowUnlocked?: boolean;
          timeoutMs?: number;
        };
    /**
     * Describe the pool on connection pool timeouts. Defaults to true. Must be a boolean (for
     * example `env.bool('DATABASE_POOL_TIMEOUT_DIAGNOSTICS', true)`): a string is not read as false.
     */
    poolTimeoutDiagnostics?: boolean;
    /**
     * Maximum time in milliseconds a query run through the query builder's `execute()` may run
     * before the database cancels it. Unset by default (no limit). Only applied on clients that
     * can cancel queries (postgres, mysql); ignored on sqlite. Streams, direct `db.connection`
     * queries, schema sync, and migrations are not covered. Must be a positive number (for
     * example `env.int('DATABASE_QUERY_TIMEOUT')`).
     */
    queryTimeout?: number;
  };
}
