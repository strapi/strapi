/**
 * Drizzle connections owned by Strapi, one per database client.
 *
 * Strapi opens transactions in two ways: with a callback, and "lifted" (`begin()` returns an
 * object, and the caller commits or rolls back later). Drizzle only has callback transactions, so
 * a lifted transaction runs Drizzle's callback and keeps it open until the caller ends it, as
 * Payload does.
 *
 * Postgres and MySQL use Drizzle's own drivers over a connection pool: each transaction takes a
 * pooled connection, so transactions and other queries run side by side.
 *
 * SQLite runs on one better-sqlite3 connection. Drizzle's better-sqlite3 driver only supports
 * synchronous transaction callbacks (an async callback commits at its first `await`), so Strapi
 * uses Drizzle's async `sqlite-proxy` driver over that connection and serialises access with a
 * lock:
 *
 * - A transaction takes the lock from `BEGIN` to `COMMIT` / `ROLLBACK`, and gets its own Drizzle
 *   database whose queries skip the lock.
 * - Every other query waits for the lock. This is what Strapi had with a one-connection pool.
 */
import { registerVectorFunctions } from '../dialects/sqlite/vector-functions';
import type { OrmDialect } from './tables';

/** The parts of a Drizzle database (or transaction) that Strapi's query layer calls */
export type DrizzleDatabase = any;

export interface OrmTransaction {
  /** The Drizzle database to run the transaction's queries on */
  db: DrizzleDatabase;
  /** The driver connection the transaction runs on (better-sqlite3, pg client, mysql2) */
  connection: unknown;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  /** Opens a savepoint inside this transaction */
  savepoint(): Promise<OrmTransaction>;
}

export interface OrmConnection {
  dialect: OrmDialect;
  db: DrizzleDatabase;
  /** Opens a transaction the caller ends with `commit()` or `rollback()` */
  begin(): Promise<OrmTransaction>;
  /**
   * Runs `cb` in a transaction, which commits when `cb` resolves and rolls back when it throws.
   */
  transaction<T>(cb: (tx: DrizzleDatabase) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** SQLite only: the one driver connection, and the lock that serialises it */
  sqlite?: { raw: unknown; lock: ReturnType<typeof createConnectionLock> };
}

export interface OrmConnectionConfig {
  client: OrmDialect;
  /** better-sqlite3: `{ filename }`; pg: a pg.PoolConfig; mysql2: a PoolOptions */
  connection: Record<string, unknown>;
  pool?: { min?: number; max?: number };
  /** RQB v2 relations, from `defineRelations` */
  relations?: unknown;
  /** Called with every query Drizzle sends */
  onQuery?: (sql: string, params: unknown[]) => void;
}

const toLogger = (config: OrmConnectionConfig) =>
  config.onQuery ? { logQuery: config.onQuery } : undefined;

/** A FIFO mutex */
export const createConnectionLock = () => {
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
    acquire,

    /** Runs `fn` once the lock is free */
    async run<T>(fn: () => T | Promise<T>): Promise<T> {
      const release = await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
};

/** Callback transactions on top of lifted ones */
const runInTransaction = async <T>(
  begin: () => Promise<OrmTransaction>,
  cb: (tx: DrizzleDatabase) => Promise<T>
): Promise<T> => {
  const trx = await begin();
  let result: T;
  try {
    result = await cb(trx.db);
  } catch (error) {
    await trx.rollback();
    throw error;
  }
  await trx.commit();
  return result;
};

const ROLLBACK = Symbol('rollback');

/**
 * Lifts a Drizzle callback transaction (or savepoint): resolves with the transaction once the
 * callback runs, and keeps the callback open until `commit()` or `rollback()`.
 */
const liftTransaction = (
  open: (cb: (tx: DrizzleDatabase) => Promise<void>) => Promise<unknown>,
  driverConnection: (tx: DrizzleDatabase) => unknown
): Promise<OrmTransaction> =>
  new Promise((resolve, reject) => {
    let started = false;
    let end!: (outcome: 'commit' | 'rollback') => void;
    const outcome = new Promise<'commit' | 'rollback'>((resolveOutcome) => {
      end = resolveOutcome;
    });

    const done = open(async (tx) => {
      started = true;
      resolve({
        db: tx,
        connection: driverConnection(tx),
        async commit() {
          end('commit');
          await done;
        },
        async rollback() {
          end('rollback');
          await done.catch((error) => {
            if (error !== ROLLBACK) {
              throw error;
            }
          });
        },
        savepoint: () => liftTransaction((cb) => tx.transaction(cb), driverConnection),
      });

      if ((await outcome) === 'rollback') {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw ROLLBACK;
      }
    });

    done.catch((error) => {
      if (!started) {
        reject(error);
      }
    });
  });

/**
 * The client of Drizzle's `sqlite-proxy` driver over a better-sqlite3 connection. `guard` decides
 * whether a query waits for a lock. Used by the Drizzle engine, and by `db.drizzle()` on the Knex
 * engine (over the connection Knex holds).
 */
export const createSqliteClient = (raw: any, guard: <T>(fn: () => T) => Promise<T>) => {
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

  return {
    all: (query: string, params: unknown[], rowMode: 'array' | 'object') =>
      guard(() => {
        const statement = prepare(query, rowMode);
        if (statement.reader) {
          return statement.all(...bind(params));
        }
        statement.run(...bind(params));
        return [];
      }),
    get: (query: string, params: unknown[], rowMode: 'array' | 'object') =>
      guard(() => prepare(query, rowMode).get(...bind(params))),
    run: (query: string, params: unknown[]) =>
      guard(() => {
        const statement = raw.prepare(query);
        if (statement.reader) {
          // e.g. `INSERT ... RETURNING` run without reading the rows
          return { rows: statement.all(...bind(params)) };
        }
        return statement.run(...bind(params));
      }),
  };
};

const createSqliteConnection = async (config: OrmConnectionConfig): Promise<OrmConnection> => {
  const { default: Database } = await import('better-sqlite3');
  const { drizzle } = await import('drizzle-orm/sqlite-proxy');

  const filename = String(config.connection.filename ?? ':memory:');
  const raw = new Database(filename);
  raw.pragma('foreign_keys = ON');
  // nearest-neighbour search on vector attributes (`orm/query/vector.ts`)
  registerVectorFunctions(raw);

  const lock = createConnectionLock();
  const createClient = (guard: <T>(fn: () => T) => Promise<T>) => createSqliteClient(raw, guard);

  const relations = config.relations as never;
  const logger = toLogger(config);
  const db = drizzle(createClient((fn) => lock.run(fn)) as never, { relations, logger });
  // queries of the transaction holding the lock
  const txDb = drizzle(createClient(async (fn) => fn()) as never, { relations, logger });

  let savepoints = 0;

  const savepoint = async (): Promise<OrmTransaction> => {
    savepoints += 1;
    const name = `strapi_sp_${savepoints}`;
    raw.exec(`SAVEPOINT ${name}`);

    return {
      db: txDb,
      connection: raw,
      async commit() {
        raw.exec(`RELEASE ${name}`);
      },
      async rollback() {
        raw.exec(`ROLLBACK TO ${name}`);
        raw.exec(`RELEASE ${name}`);
      },
      savepoint,
    };
  };

  const begin = async (): Promise<OrmTransaction> => {
    const release = await lock.acquire();
    try {
      raw.exec('BEGIN');
    } catch (error) {
      release();
      throw error;
    }

    let ended = false;
    const end = (statement: string) => {
      if (ended) {
        return;
      }
      ended = true;
      try {
        raw.exec(statement);
      } finally {
        release();
      }
    };

    return {
      db: txDb,
      connection: raw,
      async commit() {
        end('COMMIT');
      },
      async rollback() {
        end('ROLLBACK');
      },
      savepoint,
    };
  };

  return {
    dialect: 'sqlite',
    db,
    begin,
    transaction: (cb) => runInTransaction(begin, cb),
    async close() {
      await lock.run(() => raw.close());
    },
    sqlite: { raw, lock },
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
  const db = drizzle({
    client: pool,
    relations: config.relations as never,
    logger: toLogger(config),
  });
  // the pg.PoolClient the transaction holds
  const begin = () =>
    liftTransaction(
      (cb) => db.transaction(cb),
      (tx) => tx.session.client
    );

  return {
    dialect: 'postgres',
    db,
    begin,
    transaction: (cb) => runInTransaction(begin, cb),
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
  const db = drizzle({
    client: pool as never,
    relations: config.relations as never,
    logger: toLogger(config),
  });
  // mysql2's promise connection wraps the callback connection Knex expects
  const begin = () =>
    liftTransaction(
      (cb) => db.transaction(cb),
      (tx) => tx.session.client.connection
    );

  return {
    dialect: 'mysql',
    db,
    begin,
    transaction: (cb) => runInTransaction(begin, cb),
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
