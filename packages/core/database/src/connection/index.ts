import { EventEmitter } from 'node:events';
import createDebug from 'debug';

import { createMysqlDriver } from './drivers/mysql';
import { createPostgresDriver } from './drivers/postgres';
import { createSqliteDriver } from './drivers/sqlite';
import type { Driver, DriverHooks } from './drivers/types';
import { Transaction } from './transaction';
import type {
  ClientKind,
  ConnectionConfig,
  ExecuteOptions,
  Executor,
  PoolState,
  Query,
  QueryResult,
} from './types';
import { renderQuery } from './utils';

export { Transaction } from './transaction';
export { Mutex, QueryTimeoutError, AcquireTimeoutError, renderQuery } from './utils';
export type * from './types';

const debugSql = createDebug('strapi::database::sql');

const CLIENTS: ClientKind[] = ['sqlite', 'postgres', 'mysql'];

export function isDatabaseClientKind(client: unknown): client is ClientKind {
  return CLIENTS.includes(client as ClientKind);
}

export interface ConnectionOptions {
  /** Turns the user's `connection` object into driver options (paths, type casts...). */
  configure?: (connection: Record<string, any>) => void;
  /** Runs on each new native connection. */
  onConnect?: DriverHooks['onConnect'];
  logger?: { debug(message: string): void };
}

const createDriver = (
  config: ConnectionConfig,
  connection: Record<string, any>,
  hooks: DriverHooks
): Driver => {
  switch (config.client) {
    case 'postgres':
      return createPostgresDriver(config, connection, hooks);
    case 'mysql':
      return createMysqlDriver(config, connection, hooks);
    case 'sqlite':
      return createSqliteDriver(config, connection, hooks);
    default:
      throw new Error(`Unsupported database client ${config.client}`);
  }
};

/**
 * The connection pool of a Strapi database, and the Drizzle database on top of it.
 *
 * Statements are Drizzle `SQL` objects (or plain strings), rendered by the Drizzle dialect of the
 * client and run by the driver (better-sqlite3, pg or mysql2).
 */
/** Emitted before each statement runs, on the pool or in a transaction */
export interface QueryEvent {
  sql: string;
  bindings: unknown[];
}

export class Connection extends EventEmitter<{ query: [QueryEvent] }> implements Executor {
  readonly client: ClientKind;

  readonly config: ConnectionConfig;

  /** Driver options after `configure`, e.g. the resolved sqlite filename or the pg schema. */
  settings: Record<string, any> = {};

  private driver?: Driver;

  private pending?: Promise<Driver>;

  private destroyed = false;

  private readonly options: ConnectionOptions;

  constructor(config: ConnectionConfig, options: ConnectionOptions = {}) {
    super();
    if (!isDatabaseClientKind(config.client)) {
      throw new Error(`Unsupported database client ${config.client}`);
    }

    this.client = config.client;
    this.config = config;
    this.options = options;

    // An object connection is opened right away; a connection function on first use
    if (typeof config.connection !== 'function') {
      this.driver = this.open(this.resolveSettings(config.connection));
    }
  }

  private resolveSettings(connection: ConnectionConfig['connection']) {
    let settings: Record<string, any>;

    if (typeof connection === 'string') {
      const key = { sqlite: 'filename', postgres: 'connectionString', mysql: 'uri' }[this.client];
      settings = { [key]: connection };
    } else {
      // the driver gets the same object the user configured, after `configure`. Mutations
      // are visible in `strapi.config`, as they were with knex.
      settings = (connection as Record<string, any>) ?? {};
    }

    this.options.configure?.(settings);

    // never print the password: keep it out of JSON.stringify and Object.keys
    if (Object.prototype.hasOwnProperty.call(settings, 'password')) {
      Object.defineProperty(settings, 'password', { enumerable: false });
    }

    this.settings = settings;
    return settings;
  }

  private open(settings: Record<string, any>) {
    const { logger } = this.options;
    const { debug } = this.config;

    const driverSettings = { ...settings };
    // the password is not enumerable (see resolveSettings), so the spread leaves it out
    if (Object.prototype.hasOwnProperty.call(settings, 'password')) {
      driverSettings.password = settings.password;
    }
    // `schema` is Strapi's setting, not the driver's
    delete driverSettings.schema;

    return createDriver(this.config, driverSettings, {
      onConnect: async (native, run) => {
        await this.options.onConnect?.(native, run);

        const afterCreate = this.config.pool?.afterCreate;
        if (afterCreate) {
          await new Promise<void>((resolve, reject) => {
            afterCreate(native, (error) => (error ? reject(error) : resolve()));
          });
        }
      },
      onQuery: (sql, params) => {
        debugSql('%s %o', sql, params);
        if (this.listenerCount('query') > 0) {
          this.emit('query', { sql, bindings: params });
        }
        if (debug && logger) {
          logger.debug(`${sql} ${JSON.stringify(params)}`);
        }
      },
    });
  }

  /** Opens the pool, resolving a connection function first. */
  async ready(): Promise<Driver> {
    if (this.destroyed) {
      throw new Error(
        'Unable to acquire a connection: the database connection was closed by destroy(). ' +
          'Queries cannot run once the database, or the Strapi instance that owns it, is destroyed.'
      );
    }

    if (this.driver) {
      return this.driver;
    }

    if (!this.pending) {
      this.pending = (async () => {
        const resolve = this.config.connection as () => Promise<Record<string, any>>;
        const settings = await resolve();
        this.driver = this.open(this.resolveSettings({ ...settings }));
        return this.driver;
      })();
    }

    return this.pending;
  }

  /** The Drizzle database on the pool. Throws before a connection function is resolved. */
  get drizzle(): any {
    if (!this.driver) {
      throw new Error('The database connection is not open yet: call `await db.init()` first');
    }

    return this.driver.drizzle;
  }

  /** The native driver object: a pg Pool, a mysql2 Pool or a better-sqlite3 Database. */
  get native(): unknown {
    return this.driver?.native;
  }

  /** Renders a statement to SQL text and bindings, without running it. */
  toSQL(query: Query) {
    if (!this.driver) {
      throw new Error('The database connection is not open yet');
    }

    return renderQuery(this.driver.sqlDialect, query);
  }

  async execute<TRow = Record<string, any>>(
    query: Query,
    options?: ExecuteOptions
  ): Promise<QueryResult<TRow>> {
    const driver = await this.ready();
    return driver.execute<TRow>(query, options);
  }

  /** Starts a transaction on a connection held until it commits or rolls back. */
  async transaction(): Promise<Transaction> {
    const driver = await this.ready();
    const handle = await driver.acquire();
    return Transaction.begin(handle);
  }

  poolState(): PoolState | undefined {
    return this.driver?.poolState();
  }

  isDestroyed() {
    return this.destroyed;
  }

  async destroy() {
    this.destroyed = true;
    const driver = this.driver ?? (await this.pending?.catch(() => undefined));
    this.driver = undefined;
    this.pending = undefined;
    await driver?.destroy();
  }
}

export const createConnection = (config: ConnectionConfig, options?: ConnectionOptions) =>
  new Connection(config, options);
