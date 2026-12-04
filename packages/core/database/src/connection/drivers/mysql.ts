import { MySqlDialect } from 'drizzle-orm/mysql-core';

import type {
  ConnectionConfig,
  ConnectionHandle,
  ExecuteOptions,
  Query,
  QueryResult,
} from '../types';
import { AcquireTimeoutError, decorateQueryError, renderQuery, withTimeout } from '../utils';
import type { Driver, DriverHooks } from './types';

const sqlDialect = new MySqlDialect();

const toResult = (result: any): QueryResult<any> => {
  if (Array.isArray(result)) {
    // multi-statement strings return one entry per statement: keep the last one
    const isMulti = result.length > 0 && (Array.isArray(result[0]) || isHeader(result[0]));
    if (isMulti && result.length > 1 && !isRowList(result)) {
      return toResult(result[result.length - 1]);
    }
    return { rows: result, affectedRows: 0 };
  }

  return {
    rows: [],
    affectedRows: result?.affectedRows ?? 0,
    insertId: result?.insertId,
  };
};

const isHeader = (value: unknown) =>
  value !== null && typeof value === 'object' && 'affectedRows' in (value as object);

const isRowList = (list: unknown[]) =>
  list.every((item) => !Array.isArray(item) && !isHeader(item));

export const createMysqlDriver = (
  config: ConnectionConfig,
  connection: Record<string, any>,
  hooks: DriverHooks
): Driver => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mysql = require('mysql2/promise');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { drizzle } = require('drizzle-orm/mysql2');

  const pool = config.pool ?? {};
  const native = mysql.createPool({
    ...connection,
    connectionLimit: pool.max ?? 10,
    maxIdle: pool.max ?? 10,
    idleTimeout: pool.idleTimeoutMillis ?? 30_000,
    waitForConnections: true,
  });

  native.on('connection', (conn: any) => {
    // a core (callback) connection: its queries are queued before any statement of the caller
    Promise.resolve(
      hooks.onConnect?.(
        conn,
        (text: string) =>
          new Promise((resolve, reject) => {
            conn.query(text, (error: unknown, rows: unknown) =>
              error ? reject(error) : resolve(rows)
            );
          })
      )
    ).catch(() => undefined);
  });

  const acquireTimeout = config.acquireConnectionTimeout ?? pool.acquireTimeoutMillis ?? 60_000;

  const run = async (conn: any, query: Query, options?: ExecuteOptions) => {
    const { sql, params } = renderQuery(sqlDialect, query);
    hooks.onQuery?.(sql, params);

    const cancel = async () => {
      const threadId = conn.connection?.threadId ?? conn.threadId;
      if (!threadId) {
        return;
      }

      // on a connection of its own: the pool can be full of the statements to cancel
      const canceller = await mysql.createConnection(connection);
      try {
        await canceller.query(`KILL QUERY ${Number(threadId)}`);
      } finally {
        await canceller.end().catch(() => undefined);
      }
    };

    try {
      const [result] = await withTimeout<[unknown, unknown]>(
        () => conn.query({ sql, values: params }),
        options?.timeout,
        cancel,
        sql
      );
      return toResult(result);
    } catch (error) {
      throw decorateQueryError(error, sql);
    }
  };

  const getConnection = () =>
    new Promise<any>((resolve, reject) => {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        reject(new AcquireTimeoutError(acquireTimeout));
      }, acquireTimeout);

      native.getConnection().then(
        (conn: any) => {
          clearTimeout(timer);
          if (timedOut) {
            // the caller gave up: give the connection back instead of leaking it
            conn.release();
          } else {
            resolve(conn);
          }
        },
        (error: unknown) => {
          clearTimeout(timer);
          if (!timedOut) {
            reject(error);
          }
        }
      );
    });

  const acquire = async (): Promise<ConnectionHandle> => {
    const conn = await getConnection();
    return {
      drizzle: drizzle(conn, { mode: 'default' }),
      execute: (query, options) => run(conn, query, options),
      async release(error?: unknown) {
        if (error) {
          conn.destroy();
        } else {
          conn.release();
        }
      },
    };
  };

  return {
    client: 'mysql',
    sqlDialect,
    native,
    drizzle: drizzle(native, { mode: 'default' }),
    async execute(query, options) {
      // run on a held connection: the result, and a timeout's thread id, belong to it
      const handle = await acquire();
      try {
        return await handle.execute(query, options);
      } finally {
        await handle.release();
      }
    },
    acquire,
    async destroy() {
      await native.end();
    },
    poolState() {
      const inner = native.pool ?? {};
      const all = inner._allConnections?.length ?? 0;
      const free = inner._freeConnections?.length ?? 0;
      return {
        size: all,
        idle: free,
        used: all - free,
        pending: inner._connectionQueue?.length ?? 0,
        max: pool.max ?? 10,
      };
    },
  };
};
