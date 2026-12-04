import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';

import type { ConnectionConfig, ConnectionHandle, Query, QueryResult } from '../types';
import { decorateQueryError, Mutex, renderQuery } from '../utils';
import type { Driver, DriverHooks } from './types';

const sqlDialect = new SQLiteSyncDialect();

/**
 * better-sqlite3 only binds numbers, strings, bigints, buffers and null. Convert the rest the
 * way knex's better-sqlite3 client did, so existing databases read the same values back.
 */
const toBinding = (value: unknown) => {
  if (value instanceof Date) {
    return value.valueOf();
  }

  if (typeof value === 'boolean') {
    return Number(value);
  }

  if (value === undefined) {
    return null;
  }

  return value;
};

export const createSqliteDriver = (
  config: ConnectionConfig,
  connection: Record<string, any>,
  hooks: DriverHooks
): Driver => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const BetterSqlite3 = require('better-sqlite3');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { drizzle } = require('drizzle-orm/better-sqlite3');

  const { filename, options = {}, ...rest } = connection;
  const nativeOptions: Record<string, unknown> = {
    readonly: rest.readonly ?? options.readonly,
    fileMustExist: rest.fileMustExist ?? options.fileMustExist,
    timeout: rest.timeout ?? options.timeout,
    nativeBinding: rest.nativeBinding ?? options.nativeBinding,
  };
  // better-sqlite3 rejects an option that is present but undefined
  Object.keys(nativeOptions).forEach((key) => {
    if (nativeOptions[key] === undefined) {
      delete nativeOptions[key];
    }
  });
  const native = new BetterSqlite3(filename, nativeOptions);

  const lock = new Mutex();
  const acquireTimeout =
    config.acquireConnectionTimeout ?? config.pool?.acquireTimeoutMillis ?? 60_000;

  const runSync = (query: Query): QueryResult<any> => {
    const { sql, params } = renderQuery(sqlDialect, query);
    hooks.onQuery?.(sql, params);

    try {
      let statement;
      try {
        statement = native.prepare(sql);
      } catch (error) {
        // prepare() takes one statement: run parameterless scripts in one go
        if (params.length === 0 && error instanceof RangeError) {
          native.exec(sql);
          return { rows: [], affectedRows: 0 };
        }
        throw error;
      }

      const bindings = params.map(toBinding);
      if (statement.reader) {
        return { rows: statement.all(...bindings), affectedRows: 0 };
      }

      const info = statement.run(...bindings);
      return {
        rows: [],
        affectedRows: info.changes,
        insertId: Number(info.lastInsertRowid),
      };
    } catch (error) {
      throw decorateQueryError(error, sql);
    }
  };

  const ready = Promise.resolve(hooks.onConnect?.(native, async (text: string) => runSync(text)));

  const handleDrizzle = drizzle(native);

  return {
    client: 'sqlite',
    sqlDialect,
    native,
    drizzle: handleDrizzle,
    async execute(query) {
      await ready;
      // a transaction holds the only connection: wait for it to end
      if (!lock.isLocked) {
        return runSync(query);
      }
      const release = await lock.acquire(acquireTimeout);
      try {
        return runSync(query);
      } finally {
        release();
      }
    },
    async acquire(): Promise<ConnectionHandle> {
      await ready;
      const release = await lock.acquire(acquireTimeout);
      return {
        drizzle: handleDrizzle,
        execute: async (query) => runSync(query),
        async release() {
          release();
        },
      };
    },
    async destroy() {
      if (native.open) {
        native.close();
      }
    },
    poolState() {
      return {
        size: 1,
        idle: lock.isLocked ? 0 : 1,
        used: lock.isLocked ? 1 : 0,
        pending: lock.pending,
        max: 1,
      };
    },
  };
};
