/**
 * Drizzle connections owned by Strapi, one per database client.
 *
 * Postgres and MySQL use Drizzle's own drivers over a connection pool: each transaction takes a
 * pooled connection, so transactions and other queries run side by side.
 *
 * SQLite runs on one better-sqlite3 connection. Drizzle's better-sqlite3 driver only supports
 * synchronous transaction callbacks (an async callback commits at its first `await`), so Strapi
 * uses Drizzle's async `sqlite-proxy` driver over that connection and serialises access with a
 * lock:
 *
 * - The lock admits one holder at a time.
 * - A transaction holds it from `BEGIN` to `COMMIT`/`ROLLBACK`. Its own queries are recognised
 *   through AsyncLocalStorage and pass straight through.
 * - Every other query waits for the lock. This is what Strapi had with a one-connection pool.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import type { OrmDialect } from './tables';

/** The parts of a Drizzle database (or transaction) that Strapi's query layer calls */
export type DrizzleDatabase = any;

export interface OrmConnection {
  dialect: OrmDialect;
  db: DrizzleDatabase;
  /**
   * Runs `cb` in a transaction. A nested call inside `cb` opens a savepoint.
   * The transaction commits when `cb` resolves and rolls back when it throws.
   */
  transaction<T>(cb: (tx: DrizzleDatabase) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface OrmConnectionConfig {
  client: OrmDialect;
  /** better-sqlite3: `{ filename }`; pg: a pg.PoolConfig; mysql2: a PoolOptions */
  connection: Record<string, unknown>;
  pool?: { min?: number; max?: number };
  /** RQB v2 relations, from `defineRelations` */
  relations?: unknown;
}

/**
 * A FIFO lock whose holder is identified by an AsyncLocalStorage token, so code running inside
 * the holder's async context re-enters it without waiting.
 */
export const createConnectionLock = () => {
  const owner = new AsyncLocalStorage<symbol>();
  let holder: symbol | null = null;
  let tail: Promise<void> = Promise.resolve();

  const acquire = async (): Promise<() => void> => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = tail;
    tail = previous.then(() => released);
    await previous;
    return release;
  };

  return {
    /** True when the caller runs inside the context that holds the lock */
    isHeld: () => holder !== null && owner.getStore() === holder,

    /** Runs `fn` once the lock is free, unless the caller already holds it */
    async run<T>(fn: () => T | Promise<T>): Promise<T> {
      if (holder !== null && owner.getStore() === holder) {
        return fn();
      }

      const release = await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    },

    /** Takes the lock for the whole of `fn`, and marks `fn`'s async context as the holder */
    async hold<T>(fn: () => Promise<T>): Promise<T> {
      const release = await acquire();
      const token = Symbol('connection-lock-holder');
      holder = token;
      try {
        return await owner.run(token, fn);
      } finally {
        holder = null;
        release();
      }
    },
  };
};

const createSqliteConnection = async (config: OrmConnectionConfig): Promise<OrmConnection> => {
  const { default: Database } = await import('better-sqlite3');
  const { drizzle } = await import('drizzle-orm/sqlite-proxy');

  const filename = String(config.connection.filename ?? ':memory:');
  const raw = new Database(filename);
  raw.pragma('foreign_keys = ON');

  const lock = createConnectionLock();

  const prepare = (query: string, rowMode?: 'array' | 'object') => {
    const statement = raw.prepare(query);
    if (statement.reader) {
      statement.raw(rowMode === 'array');
    }
    return statement;
  };

  // better-sqlite3 binds booleans and plain objects badly (objects are read as named parameters)
  const bind = (params: unknown[]) =>
    params.map((value) => {
      if (typeof value === 'boolean') return value ? 1 : 0;
      if (value instanceof Date) return value.toISOString();
      if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
        return JSON.stringify(value);
      }
      return value;
    });

  const client = {
    all: (query: string, params: unknown[], rowMode: 'array' | 'object') =>
      lock.run(() => {
        const statement = prepare(query, rowMode);
        if (statement.reader) {
          return statement.all(...bind(params));
        }
        statement.run(...bind(params));
        return [];
      }),
    get: (query: string, params: unknown[], rowMode: 'array' | 'object') =>
      lock.run(() => prepare(query, rowMode).get(...bind(params))),
    run: (query: string, params: unknown[]) =>
      lock.run(() => {
        const statement = raw.prepare(query);
        if (statement.reader) {
          // e.g. `INSERT ... RETURNING` run without reading the rows
          return { rows: statement.all(...bind(params)) };
        }
        return statement.run(...bind(params));
      }),
  };

  const db = drizzle(client as never, { relations: config.relations as never });

  return {
    dialect: 'sqlite',
    db,
    transaction(cb) {
      if (lock.isHeld()) {
        throw new Error('Nested transactions must use the transaction object they were given');
      }
      return lock.hold(() => db.transaction(cb));
    },
    async close() {
      await lock.run(() => raw.close());
    },
  };
};

const createPostgresConnection = async (config: OrmConnectionConfig): Promise<OrmConnection> => {
  const { default: pg } = await import('pg');
  const { drizzle } = await import('drizzle-orm/node-postgres');

  const pool = new pg.Pool({
    ...config.connection,
    min: config.pool?.min,
    max: config.pool?.max,
  });
  const db = drizzle({ client: pool, relations: config.relations as never });

  return {
    dialect: 'postgres',
    db,
    transaction: (cb) => db.transaction(cb),
    close: () => pool.end(),
  };
};

const createMysqlConnection = async (config: OrmConnectionConfig): Promise<OrmConnection> => {
  const mysql = await import('mysql2/promise');
  const { drizzle } = await import('drizzle-orm/mysql2');

  const pool = mysql.createPool({
    ...config.connection,
    connectionLimit: config.pool?.max,
  });
  const db = drizzle({ client: pool as never, relations: config.relations as never });

  return {
    dialect: 'mysql',
    db,
    transaction: (cb) => db.transaction(cb),
    close: () => pool.end(),
  };
};

export const createOrmConnection = (config: OrmConnectionConfig): Promise<OrmConnection> => {
  switch (config.client) {
    case 'sqlite':
      return createSqliteConnection(config);
    case 'postgres':
      return createPostgresConnection(config);
    case 'mysql':
      return createMysqlConnection(config);
    default:
      throw new Error(`Unsupported database client ${config.client satisfies never}`);
  }
};
