import type { SQL, SQLWrapper } from 'drizzle-orm';

export type ClientKind = 'sqlite' | 'postgres' | 'mysql';

/**
 * Driver options in the shape Strapi has always accepted in `config/database`:
 * `{ client, connection, pool, acquireConnectionTimeout, debug }`. The `connection` object is
 * handed to the driver (better-sqlite3, pg or mysql2) as is.
 */
export interface ConnectionConfig {
  client: ClientKind | string;
  connection?:
    string | Record<string, any> | (() => Record<string, any> | Promise<Record<string, any>>);
  pool?: PoolConfig;
  /** Milliseconds to wait for a free pooled connection. Defaults to 60 seconds. */
  acquireConnectionTimeout?: number;
  debug?: boolean;
  [key: string]: unknown;
}

export interface PoolConfig {
  min?: number;
  max?: number;
  idleTimeoutMillis?: number;
  acquireTimeoutMillis?: number;
  /**
   * Called with each new native connection, before Strapi's own initialisation is considered
   * done. Kept for configurations written for knex/tarn.
   */
  afterCreate?: (
    conn: unknown,
    done: (error: Error | null | undefined, conn: unknown) => void
  ) => void;
  [key: string]: unknown;
}

/** Normalised result of a statement, whatever the driver. */
export interface QueryResult<TRow = Record<string, any>> {
  rows: TRow[];
  /** Rows changed by an insert, update or delete. */
  affectedRows: number;
  /** First auto-increment id of an insert (MySQL, SQLite). */
  insertId?: number;
}

export interface ExecuteOptions {
  /** Cancel the statement after this many milliseconds (postgres, mysql only). */
  timeout?: number;
}

export type Query = SQLWrapper | SQL | string;

/**
 * Something that can run SQL: the pool, or a connection held by a transaction.
 */
export interface Executor {
  /** Drizzle database bound to this executor. */
  readonly drizzle: any;
  execute<TRow = Record<string, any>>(
    query: Query,
    options?: ExecuteOptions
  ): Promise<QueryResult<TRow>>;
}

/** A connection taken out of the pool, for a transaction. */
export interface ConnectionHandle extends Executor {
  /** Returns the connection to the pool. Pass the error that broke it, to discard it instead. */
  release(error?: unknown): Promise<void>;
}

export interface PoolState {
  size: number;
  idle: number;
  used: number;
  pending: number;
  max: number;
}
