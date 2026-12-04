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

/**
 * The connection pool of postgres and mysql (sqlite uses a single connection). `min`, `max`,
 * `idleTimeoutMillis` and `acquireTimeoutMillis` are applied; the other timing options were
 * read by Knex's pool and are now ignored.
 */
type PoolConfig = {
  min?: number;
  max?: number;
  acquireTimeoutMillis?: number;
  /** @deprecated ignored since Strapi runs its queries without Knex */
  createTimeoutMillis?: number;
  /** @deprecated ignored since Strapi runs its queries without Knex */
  destroyTimeoutMillis?: number;
  idleTimeoutMillis?: number;
  /** @deprecated ignored since Strapi runs its queries without Knex */
  reapIntervalMillis?: number;
  /** @deprecated ignored since Strapi runs its queries without Knex */
  createRetryIntervalMillis?: number;
  /** Called with each new native driver connection (pg client, mysql2 connection, better-sqlite3 database) */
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

export interface Database<TClient extends Database.ClientKind = Database.ClientKind> {
  connection: DatabaseConnection<TClient>;
  settings?: {
    forceMigration?: boolean;
    runMigrations?: boolean;
    useTypescriptMigrations?: boolean;
    /**
     * @deprecated ignored: the pool diagnostics were specific to Knex's pool, which Strapi no
     * longer uses.
     */
    poolTimeoutDiagnostics?: boolean;
    /**
     * Maximum time in milliseconds a query run through the query builder's `execute()` may run
     * before the database cancels it. Unset by default (no limit). Only applied on clients that
     * can cancel queries (postgres, mysql); ignored on sqlite. Streams, `db.execute()` and
     * `db.connection.execute()` queries, schema sync, and migrations are not covered. Must be a positive number (for
     * example `env.int('DATABASE_QUERY_TIMEOUT')`).
     */
    queryTimeout?: number;
  };
}
