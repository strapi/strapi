import { is, SQL } from 'drizzle-orm';
import type { SQLWrapper } from 'drizzle-orm';

import type { Query } from './types';

export interface SqlDialect {
  sqlToQuery(sql: SQL): { sql: string; params: unknown[] };
}

/** Renders a Drizzle SQL object (or a plain SQL string) to text and bindings for a dialect. */
export const renderQuery = (
  dialect: SqlDialect,
  query: Query
): { sql: string; params: unknown[] } => {
  if (typeof query === 'string') {
    return { sql: query, params: [] };
  }

  const chunk = is(query, SQL) ? query : (query as SQLWrapper).getSQL();
  return dialect.sqlToQuery(chunk);
};

export class QueryTimeoutError extends Error {
  sql?: string;

  timeout: number;

  constructor(timeout: number, sql?: string) {
    super(`Defined query timeout of ${timeout}ms exceeded when running query.`);
    this.name = 'QueryTimeoutError';
    this.timeout = timeout;
    this.sql = sql;
  }
}

export class AcquireTimeoutError extends Error {
  constructor(timeout: number, options?: { cause?: unknown }) {
    super(
      `Unable to acquire a connection: timed out after ${timeout}ms. The pool is probably full: is a transaction held open, or a query run outside the transaction it waits for?`
    );
    this.name = 'AcquireTimeoutError';
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

/**
 * Prefix driver errors with the statement that failed, the way knex reported them, and keep
 * the statement on the error for diagnostics.
 */
export const decorateQueryError = (error: unknown, sql: string): unknown => {
  if (error instanceof Error && !(error as { sql?: string }).sql) {
    try {
      Object.defineProperty(error, 'sql', { value: sql, enumerable: false, configurable: true });
      const original = error.message;
      error.message = `${sql} - ${original}`;
      // the stack was captured with the original message: test runners and loggers print it
      if (typeof error.stack === 'string' && original && error.stack.includes(original)) {
        error.stack = error.stack.replace(original, error.message);
      }
    } catch {
      // frozen or exotic errors are reported unchanged
    }
  }

  return error;
};

/**
 * Runs `run`, and when it does not settle within `timeout` ms, calls `cancel` and rejects with
 * a `QueryTimeoutError`. The statement keeps its connection until the database stops it.
 */
export const withTimeout = async <T>(
  run: () => Promise<T>,
  timeout: number | undefined,
  cancel: () => Promise<void>,
  sql: string
): Promise<T> => {
  if (!timeout) {
    return run();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const running = run();
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      cancel()
        .catch(() => undefined)
        .finally(() => reject(new QueryTimeoutError(timeout, sql)));
    }, timeout);
  });

  try {
    const result = await Promise.race([running, expired]);
    // a cancelled statement can also end normally before `cancel` settles (MySQL's SLEEP()
    // returns 1 when killed): its result is not to be trusted
    if (timedOut) {
      throw new QueryTimeoutError(timeout, sql);
    }
    return result;
  } catch (error) {
    // once cancelled, the statement can fail with the database's own error before `cancel`
    // settles: report the timeout
    if (timedOut) {
      throw new QueryTimeoutError(timeout, sql);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    // the cancelled statement rejects later: nobody awaits it any more
    running.catch(() => undefined);
  }
};

/**
 * A FIFO lock with an acquire timeout. SQLite has a single connection: a transaction holds it
 * until it ends, and other statements wait, as they did with knex's one-connection pool.
 */
export class Mutex {
  private locked = false;

  private waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];

  get isLocked() {
    return this.locked;
  }

  get pending() {
    return this.waiters.length;
  }

  async acquire(timeout?: number): Promise<() => void> {
    if (!this.locked) {
      this.locked = true;
      return this.releaser();
    }

    await new Promise<void>((resolve, reject) => {
      const waiter = { resolve, reject };
      this.waiters.push(waiter);

      if (timeout) {
        const timer = setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) {
            this.waiters.splice(index, 1);
            reject(new AcquireTimeoutError(timeout));
          }
        }, timeout);
        waiter.resolve = () => {
          clearTimeout(timer);
          resolve();
        };
      }
    });

    return this.releaser();
  }

  private releaser() {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next.resolve();
      } else {
        this.locked = false;
      }
    };
  }
}
