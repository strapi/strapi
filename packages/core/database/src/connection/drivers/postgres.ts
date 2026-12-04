import { PgDialect } from 'drizzle-orm/pg-core';

import type {
  ConnectionConfig,
  ConnectionHandle,
  ExecuteOptions,
  Query,
  QueryResult,
} from '../types';
import { decorateQueryError, renderQuery, withTimeout, AcquireTimeoutError } from '../utils';
import type { Driver, DriverHooks } from './types';

const sqlDialect = new PgDialect();

type PgResult = { rows: any[]; rowCount: number | null };

const toResult = (result: PgResult | PgResult[]): QueryResult<any> => {
  // A multi-statement string returns one result per statement: keep the last one
  const last = Array.isArray(result) ? result[result.length - 1] : result;
  return { rows: last?.rows ?? [], affectedRows: last?.rowCount ?? 0 };
};

export const createPostgresDriver = (
  config: ConnectionConfig,
  connection: Record<string, any>,
  hooks: DriverHooks
): Driver => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pg = require('pg');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { drizzle } = require('drizzle-orm/node-postgres');

  const pool = config.pool ?? {};
  const acquireTimeout = config.acquireConnectionTimeout ?? pool.acquireTimeoutMillis ?? 60_000;
  const native = new pg.Pool({
    ...connection,
    min: pool.min ?? 0,
    max: pool.max ?? 10,
    idleTimeoutMillis: pool.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: acquireTimeout,
  });

  // An idle client that loses its connection emits on the pool. Without a listener it crashes
  // the process.
  native.on('error', () => undefined);

  native.on('connect', (client: any) => {
    // pg queues queries per client, so these run before any statement of the caller
    Promise.resolve(hooks.onConnect?.(client, (text: string) => client.query(text))).catch(
      () => undefined
    );
  });

  const run = async (client: any, query: Query, options?: ExecuteOptions) => {
    const { sql, params } = renderQuery(sqlDialect, query);
    hooks.onQuery?.(sql, params);

    const cancel = async () => {
      if (!client.processID) {
        return;
      }

      // on a connection of its own: the pool can be full of the statements to cancel
      const canceller = new pg.Client(connection);
      try {
        await canceller.connect();
        await canceller.query('SELECT pg_cancel_backend($1)', [client.processID]);
      } finally {
        await canceller.end().catch(() => undefined);
      }
    };

    try {
      const result = await withTimeout(
        () => client.query({ text: sql, values: params }),
        options?.timeout,
        cancel,
        sql
      );
      return toResult(result as PgResult);
    } catch (error) {
      throw decorateQueryError(error, sql);
    }
  };

  const acquire = async (): Promise<ConnectionHandle> => {
    let client: any;
    try {
      client = await native.connect();
    } catch (error) {
      // pg-pool's own timeout, raised for a full pool as for a slow server
      if (
        error instanceof Error &&
        /timeout exceeded when trying to connect/i.test(error.message)
      ) {
        throw new AcquireTimeoutError(acquireTimeout, { cause: error });
      }
      throw error;
    }
    return {
      drizzle: drizzle(client),
      execute: (query, options) => run(client, query, options),
      async release(error?: unknown) {
        // passing an error destroys the client instead of returning it to the pool
        client.release(error instanceof Error ? error : undefined);
      },
    };
  };

  return {
    client: 'postgres',
    sqlDialect,
    native,
    drizzle: drizzle(native),
    async execute(query, options) {
      if (!options?.timeout) {
        return run(native, query);
      }

      // a timeout needs the backend pid of the connection running the statement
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
      return {
        size: native.totalCount,
        idle: native.idleCount,
        used: native.totalCount - native.idleCount,
        pending: native.waitingCount,
        max: native.options.max,
      };
    },
  };
};
