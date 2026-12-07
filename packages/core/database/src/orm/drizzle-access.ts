/**
 * `db.drizzle()` and `db.table()`: Drizzle's query builders on both query engines.
 *
 * Code that needs SQL the entity manager does not cover (link table maintenance, bulk updates,
 * raw expressions) builds it with Drizzle instead of Knex, so it runs unchanged on either engine:
 *
 * - On the Drizzle engine, `db.drizzle()` is the engine's own Drizzle database, or the one of the
 *   current transaction.
 * - On the Knex engine (deprecated), it is a Drizzle proxy database: Drizzle builds the SQL, and it
 *   runs on the driver connection of the current Knex transaction, or on one from Knex's pool.
 *
 * `db.table(name)` returns the Drizzle table of a table Strapi manages (a model's table, a link
 * table, a component join table), built from the same schema as schema sync.
 */
import { sql, type SQLWrapper } from 'drizzle-orm';

import { metadataToSchema } from '../schema/schema';
import { transactionCtx } from '../transaction-context';
import { buildDrizzleTables, type DrizzleTables, type OrmDialect } from './tables';
import { createSqliteClient, type DrizzleDatabase } from './connection';
import { resolveDb } from './query/query-builder';

import type { Database } from '..';

const toOrmDialect = (client: string): OrmDialect => {
  if (client === 'sqlite' || client === 'postgres' || client === 'mysql') {
    return client;
  }
  throw new Error(`db.drizzle() does not support the ${client} client`);
};

// node-postgres parses dates and intervals; Drizzle's columns expect the strings (as its driver)
const PG_RAW_TYPES = new Set([1184, 1114, 1082, 1186, 1231, 1115, 1185, 1187, 1182]);

const mysqlTypeCast = (field: { type: string; string(): string | null }, next: () => unknown) =>
  field.type === 'TIMESTAMP' || field.type === 'DATETIME' || field.type === 'DATE'
    ? field.string()
    : next();

interface KnexLike {
  client: {
    acquireConnection(): Promise<any>;
    releaseConnection(connection: unknown): Promise<unknown>;
  };
  emit?(event: string, payload: unknown): void;
}

/** Runs `fn` on a driver connection of `knex`: the transaction's, or a pooled one */
const withConnection = async <T>(knex: KnexLike, fn: (connection: any) => Promise<T> | T) => {
  const connection = await knex.client.acquireConnection();
  try {
    return await fn(connection);
  } finally {
    await knex.client.releaseConnection(connection);
  }
};

interface ProxyDrivers {
  drizzle: (...args: any[]) => DrizzleDatabase;
  pgTypes?: { getTypeParser(oid: number, format: any): (value: unknown) => unknown };
}

/** Loads the Drizzle proxy driver of a dialect */
const loadProxyDriver = async (dialect: OrmDialect): Promise<ProxyDrivers> => {
  switch (dialect) {
    case 'sqlite':
      return { drizzle: (await import('drizzle-orm/sqlite-proxy')).drizzle as never };
    case 'postgres': {
      const { default: pg } = await import('pg');
      return {
        drizzle: (await import('drizzle-orm/pg-proxy')).drizzle as never,
        pgTypes: {
          getTypeParser: (oid, format) =>
            PG_RAW_TYPES.has(oid) ? (value) => value : pg.types.getTypeParser(oid, format),
        },
      };
    }
    case 'mysql':
      return { drizzle: (await import('drizzle-orm/mysql-proxy')).drizzle as never };
    default:
      throw new Error(`Unsupported database client ${dialect satisfies never}`);
  }
};

/** A Drizzle proxy database whose queries run on the connections of a Knex instance */
const createKnexProxy = (
  dialect: OrmDialect,
  { drizzle, pgTypes }: ProxyDrivers,
  knex: () => KnexLike,
  root: () => KnexLike
): DrizzleDatabase => {
  // announced on the root connection, where listeners of `db.connection.on('query')` are
  const log = (sql: string, bindings: unknown[]) =>
    root().emit?.('query', { sql, bindings, engine: 'drizzle' });

  switch (dialect) {
    case 'sqlite': {
      const through =
        (method: 'all' | 'get' | 'run') =>
        (sql: string, params: unknown[], rowMode: 'array' | 'object') => {
          log(sql, params);
          return withConnection(knex(), (connection) =>
            createSqliteClient(connection, async (fn) => fn())[method](sql, params, rowMode)
          );
        };
      return drizzle({ all: through('all'), get: through('get'), run: through('run') });
    }
    case 'postgres':
      return drizzle(async (sql: string, params: unknown[], method: 'all' | 'execute') => {
        log(sql, params);
        return withConnection(knex(), async (connection) => {
          const result = await connection.query({
            text: sql,
            values: params,
            types: pgTypes,
            rowMode: method === 'all' ? 'array' : undefined,
          });
          // `execute()` returns node-postgres' result, as on the Drizzle engine
          return { rows: method === 'all' ? result.rows : result };
        });
      });
    case 'mysql':
      return drizzle(async (sql: string, params: unknown[], method: 'all' | 'execute') => {
        log(sql, params);
        return withConnection(
          knex(),
          (connection) =>
            new Promise((resolve, reject) => {
              connection.query(
                { sql, typeCast: mysqlTypeCast, rowsAsArray: method === 'all' },
                params,
                (error: unknown, result: unknown, fields: unknown) => {
                  if (error) {
                    reject(error);
                    return;
                  }
                  // `execute()` returns mysql2's [result, fields], as on the Drizzle engine
                  resolve({ rows: method === 'all' ? result : [result, fields] });
                }
              );
            })
        );
      });
    default:
      throw new Error(`Unsupported database client ${dialect satisfies never}`);
  }
};

export interface DrizzleAccess {
  /** Loads the proxy driver of the Knex engine; called by `Database.init()` */
  init(): Promise<void>;
  drizzle(transaction?: unknown): DrizzleDatabase;
  table(name: string): DrizzleTables[string];
  rows<T = Record<string, unknown>>(query: SQLWrapper, transaction?: unknown): Promise<T[]>;
  hasTable(name: string, transaction?: unknown): Promise<boolean>;
  insertInBatches(
    name: string,
    rows: Record<string, unknown>[],
    transaction?: unknown
  ): Promise<void>;
}

/** A transaction as callers pass it: a Knex or engine transaction, or `db.transaction()`'s object */
const unwrap = (transaction: unknown) => {
  const value = transaction as { get?: () => unknown } | null | undefined;
  return typeof value?.get === 'function' ? value.get() : value;
};

export const createDrizzleAccess = (db: Database): DrizzleAccess => {
  let tables: DrizzleTables | null = null;
  let driver: ProxyDrivers | null = null;
  let rootProxy: DrizzleDatabase | null = null;
  const rootConnection = () => db.connection as unknown as KnexLike;

  return {
    async init() {
      tables = null;
      rootProxy = null;
      driver = null;
      // a client Drizzle has no driver for fails in `drizzle()`, not here
      if (!db.orm && ['sqlite', 'postgres', 'mysql'].includes(db.dialect.client)) {
        driver = await loadProxyDriver(toOrmDialect(db.dialect.client));
      }
    },

    drizzle(transaction) {
      const explicit = unwrap(transaction) ?? null;
      if (db.orm) {
        return resolveDb(db, explicit);
      }
      const dialect = toOrmDialect(db.dialect.client);
      if (!driver) {
        throw new Error('db.drizzle() is available once the database is initialized');
      }

      if (explicit) {
        return createKnexProxy(dialect, driver, () => explicit as KnexLike, rootConnection);
      }
      // the current transaction, or Knex's pool
      rootProxy ??= createKnexProxy(
        dialect,
        driver,
        () => (transactionCtx.get() as unknown as KnexLike) ?? rootConnection(),
        rootConnection
      );
      return rootProxy;
    },

    table(name) {
      tables = db.orm
        ? db.orm.tables
        : (tables ??
          buildDrizzleTables(metadataToSchema(db.metadata), {
            dialect: toOrmDialect(db.dialect.client),
            schemaName: db.getSchemaName(),
          }));

      const table = tables[name];
      if (!table) {
        throw new Error(`Unknown table ${name}`);
      }
      return table;
    },
    async rows(query, transaction) {
      const database = this.drizzle(transaction);
      switch (toOrmDialect(db.dialect.client)) {
        case 'sqlite':
          return database.all(query);
        case 'postgres':
          return (await database.execute(query)).rows;
        case 'mysql':
          return (await database.execute(query))[0];
        default:
          throw new Error(`Unsupported database client ${db.dialect.client}`);
      }
    },

    async hasTable(name, transaction) {
      const schemaName = db.getSchemaName();
      let query: SQLWrapper;
      switch (toOrmDialect(db.dialect.client)) {
        case 'sqlite':
          query = sql`select 1 as found from sqlite_master where type = 'table' and name = ${name}`;
          break;
        case 'postgres':
          query = sql`select 1 as found from information_schema.tables where table_schema = ${
            schemaName ?? sql`current_schema()`
          } and table_name = ${name}`;
          break;
        default:
          query = sql`select 1 as found from information_schema.tables where table_schema = database() and table_name = ${name}`;
      }
      return (await this.rows(query, transaction)).length > 0;
    },

    async insertInBatches(name, rows, transaction) {
      const table = this.table(name);
      const size = db.dialect.getBatchInsertSize();
      for (let start = 0; start < rows.length; start += size) {
        await this.drizzle(transaction)
          .insert(table)
          .values(rows.slice(start, start + size));
      }
    },
  };
};
