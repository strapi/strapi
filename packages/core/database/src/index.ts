import path from 'node:path';

import { sql, type SQL } from 'drizzle-orm';
import { Dialect, getDialect } from './dialects';
import { createSchemaProvider, SchemaProvider } from './schema';
import { createMetadata, Metadata } from './metadata';
import { createEntityManager, EntityManager } from './entity-manager';
import { createMigrationsProvider, MigrationProvider } from './migrations';
import { createLifecyclesProvider, LifecycleProvider } from './lifecycles';
import { createConnection, Connection } from './connection';
import type {
  ConnectionConfig,
  ExecuteOptions,
  Executor,
  Query,
  QueryResult,
  Transaction,
} from './connection';
import * as ddl from './schema/ddl';
import { createDrizzleSchema, type DrizzleSchema } from './drizzle';
import * as errors from './errors';
import { Callback, transactionCtx, TransactionObject } from './transaction-context';
import { validateDatabase } from './validations';
import { appendCallerStack } from './utils/async-stack';
import type { Model } from './types';
import { createRepairManager, type RepairManager } from './repairs';
import { createScopeRegistry, type ScopeRegistry } from './query/scopes';

/**
 * Commit and rollback hooks run after the transaction has already settled.
 * Log a useful message for Error instances and for thrown non-errors.
 */
const formatHookError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  try {
    const serialized = JSON.stringify(error);
    return typeof serialized === 'string' ? serialized : '';
  } catch {
    // Circular values have no JSON form.
    return 'Unserializable value';
  }
};

/** Drivers and hooks can reject with any value. Callers receive an Error. */
const asThrownError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

export { isSQLQuery, raw } from './utils/sql';
export { isDatabaseClientKind, Connection, Transaction, QueryTimeoutError } from './connection';
export type {
  ConnectionConfig,
  ExecuteOptions,
  Executor,
  Query,
  QueryEvent,
  QueryResult,
} from './connection';
export { createDrizzleSchema } from './drizzle';
export type { DrizzleSchema } from './drizzle';
export { sql } from 'drizzle-orm';
export type { SQL } from 'drizzle-orm';
export { attributeNaming } from './metadata';
export { createField } from './fields';
export type { AttributeNaming, Meta } from './metadata';
export type {
  AttributeRenamesOperation,
  Migration,
  BuiltMigrationFile,
  MigrationFileBuilder,
  MigrationFileFormat,
  MigrationFileOperation,
} from './migrations';
export type { Event } from './lifecycles';
export type { QueryScope, QueryScopeContext, ScopeRegistry } from './query/scopes';
export type { Attribute, Model, JoinTable } from './types';
export type { AttributeRenameHandler, AttributeRenames } from './schema';
export type { Identifiers } from './utils/identifiers';
export type { PoolState } from './connection';

interface Settings {
  forceMigration?: boolean;
  runMigrations?: boolean;
  /**
   * Maximum time in milliseconds a query run through the query builder's `execute()` may run
   * before the database cancels it. Unset by default (no limit). Only applied on clients that
   * can cancel queries (postgres, mysql); ignored on sqlite. Streams, direct `db.connection`
   * queries, schema sync, and migrations are not covered. Must be a positive number (for
   * example `env.int('DATABASE_QUERY_TIMEOUT')`).
   */
  queryTimeout?: number;
  migrations: {
    dir: string;
  };
  [key: string]: unknown;
}

export type Logger = Record<
  'info' | 'warn' | 'error' | 'debug',
  (message: string | Record<string, unknown>) => void
>;

/** What the callback of `db.transaction(cb)` receives */
export interface TransactionCallbackParams {
  /** The transaction: run statements with `trx.execute()` or `trx.drizzle` */
  trx: Transaction;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
  /** Runs `cb` after the outermost transaction commits */
  onCommit: (cb: Callback) => void;
  /** Runs `cb` after the outermost transaction rolls back */
  onRollback: (cb: Callback) => void;
}

export type TransactionCallback = (params: TransactionCallbackParams) => unknown;

export interface DatabaseConfig {
  connection: ConnectionConfig;
  settings: Settings;
  logger?: Logger;
  /** Lifecycle phase of the host application, e.g. "boot" or "runtime", for pool timeout reports. */
  getPhase?: () => string | undefined;
}

const assertValidQueryTimeout = (queryTimeout: unknown) => {
  if (queryTimeout === undefined) {
    return;
  }

  // A string (e.g. a raw `env('DATABASE_QUERY_TIMEOUT')`) would be silently ignored, leaving
  // users thinking they are protected when they are not
  if (typeof queryTimeout !== 'number' || !Number.isFinite(queryTimeout) || queryTimeout <= 0) {
    // JSON.stringify keeps strings quoted ("5000" vs 5000) but turns NaN and Infinity into null
    const received =
      typeof queryTimeout === 'string' ? JSON.stringify(queryTimeout) : String(queryTimeout);

    throw new Error(
      `Invalid database setting "queryTimeout": expected a positive number of milliseconds, received ${received}. Use env.int() when reading it from an environment variable.`
    );
  }
};

class Database {
  connection: Connection;

  dialect: Dialect;

  config: DatabaseConfig;

  metadata: Metadata;

  schema: SchemaProvider;

  migrations: MigrationProvider;

  lifecycles: LifecycleProvider;

  unstable_scopes: ScopeRegistry;

  entityManager: EntityManager;

  repair: RepairManager;

  logger: Logger;

  private phase?: string;

  /** Set by `init()`, so `query()` can tell an unknown model from a call made before init. */
  private isInitialized = false;

  constructor(config: DatabaseConfig) {
    this.config = {
      ...config,
      settings: {
        forceMigration: true,
        runMigrations: true,
        ...config.settings,
      },
    };

    this.logger = config.logger ?? console;

    assertValidQueryTimeout(this.config.settings.queryTimeout);

    this.dialect = getDialect(this);

    this.metadata = createMetadata([]);

    this.connection = createConnection(this.config.connection, {
      configure: (settings) => this.dialect.configure(settings),
      // per-connection settings: sqlite pragmas, postgres search_path, mysql session variables
      onConnect: (native, run) => this.dialect.initialize(native, run),
      logger: this.logger,
    });

    this.schema = createSchemaProvider(this);

    this.migrations = createMigrationsProvider(this);
    this.lifecycles = createLifecyclesProvider(this);
    this.unstable_scopes = createScopeRegistry();

    this.entityManager = createEntityManager(this);

    this.repair = createRepairManager(this);
  }

  async init({ models }: { models: Model[] }) {
    // a connection function is resolved, and the pool opened, here
    await this.connection.ready();

    this.metadata.loadModels(models);
    this.isInitialized = true;
    await validateDatabase(this);
    return this;
  }

  query(uid: string) {
    if (!this.metadata.has(uid)) {
      if (this.isInitialized === false) {
        throw new Error(
          `Model ${uid} not found: the database is not initialized yet. ` +
            'Strapi initializes it when the bootstrap phase starts: query models from a bootstrap function or later, not from a register function.'
        );
      }

      throw new Error(`Model ${uid} not found`);
    }

    return this.entityManager.getRepository(uid);
  }

  inTransaction() {
    return !!transactionCtx.get();
  }

  /**
   * Labels pool timeout reports raised while `fn` runs, for example "schema sync". Nested calls
   * restore the outer label. Calls that overlap without nesting can restore the wrong label; core
   * only nests them (schema sync, then a migration).
   *
   * The label is process-wide, not per call: a call made at runtime relabels every concurrent
   * timeout report until it returns. It is meant for boot-time work (schema sync, migrations).
   *
   * @internal
   */
  async runInPhase<T>(phase: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.phase;
    this.phase = phase;

    try {
      return await fn();
    } finally {
      this.phase = previous;
    }
  }

  /**
   * Run work inside a DB transaction. On a fulfilled callback, the transaction
   * is committed; on rejection, it is rolled back. The callback receives the transaction
   * (`trx`, whose `drizzle` property is a Drizzle database bound to it) and `commit` and
   * `rollback` helpers: if you call `rollback` and return without
   * throwing, the implementation avoids attempting a second `commit` on an
   * already-finalised transactor.
   *
   * A call inside another transaction joins it, without a savepoint: it neither commits nor rolls
   * back on its own. If `cb` throws and a caller catches the error, the writes `cb` made before
   * the error are committed with the outer transaction. Use `savepoint` to undo them.
   */
  transaction(): Promise<TransactionObject>;
  transaction<TCallback extends TransactionCallback>(
    c: TCallback
  ): Promise<Awaited<ReturnType<TCallback>>>;
  async transaction<TCallback extends TransactionCallback>(
    cb?: TCallback
  ): Promise<Awaited<ReturnType<TCallback>> | TransactionObject> {
    const notNestedTransaction = !transactionCtx.get();
    const trx = notNestedTransaction
      ? await this.startTransaction()
      : (transactionCtx.get() as Transaction);
    const logger = this.logger;

    async function commit() {
      if (notNestedTransaction) {
        await transactionCtx.commit(trx, (error) => {
          logger.error(
            `Commit hook failed after the transaction committed: ${formatHookError(error)}`
          );
        });
      }
    }

    async function rollback() {
      if (notNestedTransaction) {
        await transactionCtx.rollback(trx, (error) => {
          logger.error(
            `Rollback hook failed after the transaction rolled back: ${formatHookError(error)}`
          );
        });
      }
    }

    if (!cb) {
      return { commit, rollback, get: () => trx };
    }

    return await transactionCtx.run(
      trx,
      async () => {
        try {
          const callbackParams: TransactionCallbackParams = {
            trx,
            commit,
            rollback,
            onCommit: transactionCtx.onCommit,
            onRollback: transactionCtx.onRollback,
          };
          const res = (await cb(callbackParams)) as Awaited<ReturnType<TCallback>>;
          await commit();
          return res;
        } catch (error) {
          await rollback();
          throw error;
        }
      },
      this
    );
  }

  /**
   * Runs `cb` in a savepoint of the current transaction, so a failure undoes only `cb`'s writes.
   * If `cb` throws, its writes are rolled back, the `onCommit` callbacks registered in it are
   * dropped, its `onRollback` callbacks run, and the error is rethrown. The transaction stays
   * usable, on Postgres also after a database error, but not after a MySQL deadlock, which rolls
   * back the whole transaction: the savepoint then can't be rolled back to, and it throws an
   * `errors.SavepointError`, as when it can't be released. Throws if called outside a transaction.
   */
  savepoint<T>(cb: () => Promise<T> | T): Promise<T> {
    return transactionCtx.savepoint(cb);
  }

  /**
   * Starts a top-level transaction. On failure the stack is extended with the frames of our
   * callers, which the pool's promise chain loses.
   */
  private async startTransaction(): Promise<Transaction> {
    try {
      return await this.connection.transaction();
    } catch (error) {
      appendCallerStack(error);
      throw error;
    }
  }

  getSchemaName(): string | undefined {
    return this.connection.settings.schema;
  }

  /**
   * The executor statements should run on: the transaction of the current context, if any,
   * otherwise the pool.
   */
  getExecutor(): Transaction | Connection {
    return (transactionCtx.get() as Transaction | null | undefined) ?? this.connection;
  }

  /**
   * Runs a statement (a Drizzle `sql` object or a plain string) in the current transaction, if
   * any, and returns its rows.
   *
   * @example
   * const { rows } = await strapi.db.execute(sql`select count(*) as count from ${db.table('files')}`);
   */
  execute<TRow = Record<string, any>>(
    query: Query,
    options?: ExecuteOptions
  ): Promise<QueryResult<TRow>> {
    return this.getExecutor().execute<TRow>(query, options);
  }

  /**
   * The Drizzle database to use for hand-written queries: bound to the transaction of the current
   * context, if any, otherwise to the pool.
   *
   * Strapi's tables are available as Drizzle tables in `db.tables`.
   */
  get drizzle(): any {
    return this.getExecutor().drizzle;
  }

  private cachedDrizzleSchema?: { metadata: Metadata; size: number; schema: DrizzleSchema };

  /**
   * The Drizzle schema generated from the models: one Drizzle table per Strapi table (content
   * types, components, join tables), typed for the configured dialect.
   */
  get drizzleSchema(): DrizzleSchema {
    const cached = this.cachedDrizzleSchema;
    if (cached && cached.metadata === this.metadata && cached.size === this.metadata.size) {
      return cached.schema;
    }

    const schema = createDrizzleSchema(this);
    this.cachedDrizzleSchema = { metadata: this.metadata, size: this.metadata.size, schema };
    return schema;
  }

  /** Drizzle tables of all the models, by table name. */
  get tables() {
    return this.drizzleSchema.tables;
  }

  /** A table identifier, qualified with the configured postgres schema. */
  table(tableName: string): SQL {
    const schema = this.getSchemaName();
    return schema
      ? sql`${sql.identifier(schema)}.${sql.identifier(tableName)}`
      : sql`${sql.identifier(tableName)}`;
  }

  /** Whether a table exists (in the configured schema), checked on `trx` or the current executor */
  hasTable(tableName: string, trx?: Executor): Promise<boolean> {
    return ddl.hasTable(this, tableName, trx);
  }

  /** Whether a column exists on a table, checked on `trx` or the current executor */
  hasColumn(tableName: string, columnName: string, trx?: Executor): Promise<boolean> {
    return ddl.hasColumn(this, tableName, columnName, trx);
  }

  // Returns basic info about the database connection
  getInfo() {
    const connectionSettings = this.connection?.settings || {};
    const client = this.dialect?.client || '';

    let displayName = '';
    let schema;

    // For SQLite, get the relative filename
    if (client === 'sqlite') {
      const absolutePath = connectionSettings?.filename;
      if (absolutePath) {
        displayName = path.relative(process.cwd(), absolutePath);
      }
    }
    // For other dialects, get the database name
    else {
      displayName = connectionSettings?.database;
      schema = connectionSettings?.schema;
    }

    return {
      displayName,
      schema,
      client,
    };
  }

  queryBuilder(uid: string) {
    return this.entityManager.createQueryBuilder(uid);
  }

  /**
   * Wait for `onCommit` and `onRollback` hooks still running on this database.
   * The transaction call itself does not wait, so a test that reads a hook's
   * side effect does. `destroy()` stops waiting after 10 seconds.
   */
  settleTransactionHooks(timeoutMs?: number) {
    return transactionCtx.settleHooks(this, timeoutMs);
  }

  async destroy() {
    // A commit hook can still write. Timestamp and model subscribers have to
    // stay registered until that write finishes. Clearing them first stores
    // the row with NULL createdAt and updatedAt.
    let drained = true;
    let settleError: unknown;
    let failedToSettle = false;
    try {
      drained = await this.settleTransactionHooks();
    } catch (error) {
      failedToSettle = true;
      settleError = error;
    }

    await this.lifecycles.clear();

    // Close the pool before reporting a drain failure. Throwing from `finally`
    // hides a close failure, and lint rejects that throw.
    let closeError: unknown;
    let failedToClose = false;
    try {
      if (!drained) {
        this.logger.warn('Closing the database connection with transaction hooks still running');
      }
      await this.connection.destroy();
    } catch (error) {
      failedToClose = true;
      closeError = error;
    }

    if (failedToSettle) {
      throw asThrownError(settleError);
    }

    if (failedToClose) {
      throw asThrownError(closeError);
    }
  }
}

export { Database, errors };
