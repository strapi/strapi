import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';

import type { Database } from '..';

export const DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS = 250;
export const DEFAULT_MIGRATION_LOCK_WAIT_LOG_INTERVAL_MS = 30_000;
export const DEFAULT_MYSQL_LOCK_WAIT_TIMEOUT_SECONDS = 90;
export const DEFAULT_MYSQL_LOCK_KEEPALIVE_INTERVAL_MS = 30_000;
export const DEFAULT_POSTGRES_LOCK_IDLE_TIMEOUT_SECONDS = 90;
export const DEFAULT_POSTGRES_LOCK_KEEPALIVE_INTERVAL_MS = 30_000;
export const DEFAULT_MIGRATION_LOCK_MAX_RECONNECTS = 5;
export const DEFAULT_MIGRATION_LOCK_RECONNECT_DELAY_MS = 1000;

export class MigrationLockTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationLockTimeoutError';
  }
}

export interface MigrationLockOptions {
  /**
   * Maximum time in seconds to wait when another instance actively holds the lock.
   * When omitted, waits indefinitely (logging periodically) until the lock is released.
   */
  timeoutSeconds?: number;
  pollIntervalMs?: number;
  waitLogIntervalMs?: number;
  /**
   * Delay before opening a new lock connection after the previous one was lost
   * while waiting. Defaults to DEFAULT_MIGRATION_LOCK_RECONNECT_DELAY_MS.
   */
  reconnectDelayMs?: number;
}

interface KnexLockClient {
  acquireRawConnection?: () => Promise<unknown>;
  destroyRawConnection?: (connection: unknown) => Promise<unknown>;
  config?: { connectionPool?: unknown };
  _ownsPool?: boolean;
  connectionConfigProvider?: unknown;
}

/**
 * Returns why the lock cannot run on a dedicated out-of-pool connection, or
 * `undefined` when it can. A waiting instance holds its connection for the whole
 * wait, so the lock must never take a connection from the Knex pool.
 */
const getUnsupportedLockReason = (client: KnexLockClient): string | undefined => {
  if (Boolean(client.config?.connectionPool) || client._ownsPool === false) {
    return 'an external connection pool is configured';
  }
  if (typeof client.connectionConfigProvider === 'function') {
    return 'a dynamic connection configuration is configured';
  }
  if (
    typeof client.acquireRawConnection !== 'function' ||
    typeof client.destroyRawConnection !== 'function'
  ) {
    return 'the database client cannot open out-of-pool connections';
  }
  return undefined;
};

export interface AdvisoryLockKeepAlive {
  intervalMs: number;
  ping: (conn: unknown) => Promise<void>;
}

export interface AdvisoryLockAcquireHooks {
  /**
   * Called after a poll on the current connection confirmed that another instance
   * holds the lock and this connection is healthy. Resets the consecutive
   * reconnect budget, so only back-to-back failures count against `maxReconnects`.
   */
  onWaiting: () => void;
}

export interface AdvisoryLockHandlers {
  lockName: string;
  acquire: (conn: unknown, hooks: AdvisoryLockAcquireHooks) => Promise<boolean | void>;
  release: (conn: unknown) => Promise<void>;
  keepAlive?: AdvisoryLockKeepAlive;
  /**
   * When `false`, non-timeout lock acquisition errors are rethrown instead of
   * falling back to unlocked execution. Defaults to `true`.
   */
  allowUnlocked?: boolean;
  /**
   * How many times to open a new lock connection after the connection is lost
   * while this instance is waiting for another instance to release the lock.
   */
  maxReconnects?: number;
  reconnectDelayMs?: number;
  /**
   * Optional absolute deadline (ms since epoch) when an explicit timeoutSeconds
   * was requested, so mid-wait reconnects respect the timeout instead of sleeping
   * past it or failing open.
   */
  deadlineMs?: number;
  createTimeoutError?: () => MigrationLockTimeoutError;
}

const syncLockStorage = new AsyncLocalStorage<Map<Database, Set<string>>>();

export const isInsideSyncMigrationLock = (db: Database, lockName: string): boolean => {
  const store = syncLockStorage.getStore();
  return store?.get(db)?.has(lockName) ?? false;
};

/**
 * Runs `fn` while holding the dialect migration lock and marks `(db, lockName)`
 * in AsyncLocalStorage so nested migration provider calls within `schema.sync()`
 * reuse the outer lock instead of opening a second lock connection.
 */
export const runWithSyncMigrationLock = async <T>(
  db: Database,
  lockName: string,
  fn: () => Promise<T>
): Promise<T> => {
  if (isInsideSyncMigrationLock(db, lockName)) {
    return fn();
  }

  const runInsideScope = () => {
    const existing = syncLockStorage.getStore();
    const next = new Map<Database, Set<string>>();
    if (existing) {
      for (const [k, v] of existing.entries()) {
        next.set(k, new Set(v));
      }
    }
    const dbLocks = next.get(db) ?? new Set<string>();
    dbLocks.add(lockName);
    next.set(db, dbLocks);

    return syncLockStorage.run(next, fn);
  };

  if (db.dialect?.withMigrationLock) {
    return db.dialect.withMigrationLock(lockName, runInsideScope);
  }

  return runInsideScope();
};

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const formatErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    const sqlMessage =
      'sqlMessage' in error && typeof (error as { sqlMessage?: unknown }).sqlMessage === 'string'
        ? (error as { sqlMessage: string }).sqlMessage
        : '';
    if (sqlMessage && !error.message.includes(sqlMessage)) {
      return `${error.message} (${sqlMessage})`;
    }
    return error.message;
  }

  return String(error);
};

/**
 * Raised by a dialect `acquire` when the lock connection fails after this instance
 * has started waiting for another holder. This instance holds nothing at that point,
 * so it is safe to open a new connection and keep waiting. The original error is kept
 * in `causeError`.
 */
export class MigrationLockConnectionLostError extends Error {
  readonly causeError: unknown;

  constructor(lockName: string, causeError: unknown) {
    super(
      `Lost the connection while waiting for migration lock "${lockName}": ${formatErrorMessage(causeError)}`
    );
    this.name = 'MigrationLockConnectionLostError';
    this.causeError = causeError;
  }
}

/**
 * Derives a deterministic pair of signed 32-bit integers for PostgreSQL's
 * `pg_advisory_xact_lock(int4, int4)` / `pg_try_advisory_xact_lock(int4, int4)`.
 */
export const getPostgresAdvisoryLockKeys = (key: string): [number, number] => {
  const digest = crypto.createHash('sha256').update(key).digest();
  return [digest.readInt32BE(0), digest.readInt32BE(4)];
};

/**
 * Derives a fixed-length MySQL `GET_LOCK` name (<= 64 characters) scoped to
 * the target database and logical lock name.
 */
export const getMysqlLockName = (database: string, lockName: string): string => {
  const digest = crypto
    .createHash('sha256')
    .update(`strapi:${database}:${lockName}`)
    .digest('hex')
    .slice(0, 32);

  return `strapi_mig_${digest}`;
};

/**
 * Normalizes MySQL / MariaDB `GET_LOCK()` return values across driver typeCast
 * modes (`TINY(1)` -> boolean, `bigNumberStrings` -> string, standard -> number).
 */
export const parseMysqlLockResult = (rawValue: unknown): 0 | 1 | null => {
  if (rawValue === 1 || rawValue === '1' || rawValue === true || rawValue === BigInt(1)) {
    return 1;
  }

  if (rawValue === 0 || rawValue === '0' || rawValue === false || rawValue === BigInt(0)) {
    return 0;
  }

  return null;
};

/**
 * Pins a dedicated out-of-pool raw connection (never taken from the Knex pool,
 * so waiting instances cannot starve it) so session-scoped (MySQL
 * `GET_LOCK`) and transaction-scoped (PostgreSQL `pg_try_advisory_xact_lock`
 * inside an open transaction) advisory locks are acquired and released on the
 * exact same connection, always released in `finally` without masking errors
 * thrown by `fn`.
 *
 * Fail-open guarantee (when `allowUnlocked` is not `false`): if the client
 * cannot open out-of-pool raw connections, or if acquiring the lock connection
 * or lock fails before another holder was seen (for example PXC
 * `pxc_strict_mode`, MariaDB Galera, unsupported proxy/GUC, or permission
 * errors), any opened lock connection is cleaned up, a warning is logged, and
 * `fn` runs without a distributed lock. When `allowUnlocked` is `false`, those
 * failures throw instead (unsupported clients throw before opening a
 * connection). Once another holder was seen, a lost connection is retried up to
 * `maxReconnects` consecutive times (reset on each confirming poll via
 * `onWaiting`); if the reconnect budget or deadline is exhausted, it throws
 * rather than falling back to an unlocked run.
 */
export const runWithPinnedConnectionLock = async <T>(
  db: Database,
  {
    lockName,
    acquire,
    release,
    keepAlive,
    allowUnlocked = true,
    maxReconnects = DEFAULT_MIGRATION_LOCK_MAX_RECONNECTS,
    reconnectDelayMs = DEFAULT_MIGRATION_LOCK_RECONNECT_DELAY_MS,
    deadlineMs,
    createTimeoutError,
  }: AdvisoryLockHandlers,
  fn: () => Promise<T>
): Promise<T> => {
  const client = db.connection.client as KnexLockClient;
  const unsupportedReason = getUnsupportedLockReason(client);
  if (unsupportedReason) {
    if (allowUnlocked === false) {
      throw new Error(`Cannot acquire migration lock "${lockName}": ${unsupportedReason}.`);
    }

    db.logger?.warn(
      `Migration lock "${lockName}" is not used because ${unsupportedReason}; continuing without a distributed lock.`
    );
    return fn();
  }

  let conn: unknown;
  let hasConnection = false;
  let lockAcquired = false;

  const disposeConnection = async () => {
    if (!hasConnection) {
      return;
    }

    const activeConn = conn;
    hasConnection = false;
    conn = undefined;

    try {
      await client.destroyRawConnection!(activeConn);
    } catch (error) {
      db.logger?.warn(`Failed to close migration lock connection: ${formatErrorMessage(error)}`);
    }
  };

  let wasWaiting = false;
  // Reconnects since the last poll that confirmed another instance holds the lock.
  let consecutiveReconnects = 0;
  const acquireHooks: AdvisoryLockAcquireHooks = {
    onWaiting() {
      consecutiveReconnects = 0;
    },
  };

  for (;;) {
    try {
      conn = await client.acquireRawConnection!();
      hasConnection = true;

      const acquired = await acquire(conn, acquireHooks);
      lockAcquired = acquired !== false;
      break;
    } catch (error) {
      await disposeConnection();

      if (error instanceof MigrationLockTimeoutError) {
        throw error;
      }

      if (error instanceof MigrationLockConnectionLostError) {
        wasWaiting = true;
      }

      if (wasWaiting && deadlineMs !== undefined && Date.now() >= deadlineMs) {
        throw (
          createTimeoutError?.() ??
          new MigrationLockTimeoutError(
            `Timed out waiting for migration lock "${lockName}" after connection loss.`
          )
        );
      }

      // The connection dropped while waiting for another instance (or a reconnect
      // attempt failed to establish a replacement connection). Open a new one and
      // keep waiting, so the wait does not turn into an unlocked run.
      if (wasWaiting && consecutiveReconnects < maxReconnects) {
        consecutiveReconnects += 1;
        db.logger?.warn(
          `${formatErrorMessage(error)}; reconnecting (${consecutiveReconnects}/${maxReconnects}).`
        );
        const sleepMs =
          deadlineMs === undefined
            ? reconnectDelayMs
            : Math.min(reconnectDelayMs, Math.max(0, deadlineMs - Date.now()));
        await sleep(sleepMs);
        continue;
      }

      if (wasWaiting || allowUnlocked === false) {
        throw error;
      }

      db.logger?.warn(
        `Could not acquire migration lock "${lockName}" (${formatErrorMessage(error)}); continuing without a distributed lock.`
      );

      return fn();
    }
  }

  let keepAliveTimer: ReturnType<typeof setInterval> | undefined;
  let keepAliveInFlight: Promise<void> | null = null;
  let keepAliveStopped = false;

  if (lockAcquired && keepAlive && keepAlive.intervalMs > 0) {
    keepAliveTimer = setInterval(() => {
      if (keepAliveStopped || keepAliveInFlight) {
        return;
      }

      keepAliveInFlight = keepAlive
        .ping(conn)
        .catch(() => {
          // Ignore keepalive errors; finally will handle unlock / connection disposal.
        })
        .finally(() => {
          keepAliveInFlight = null;
        });
    }, keepAlive.intervalMs);
    keepAliveTimer.unref?.();
  }

  try {
    return await fn();
  } finally {
    keepAliveStopped = true;
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
    }
    if (keepAliveInFlight) {
      await keepAliveInFlight;
    }

    if (lockAcquired && hasConnection) {
      try {
        await release(conn);
      } catch (error) {
        db.logger?.warn(
          `Failed to release migration lock "${lockName}": ${formatErrorMessage(error)}`
        );
      }
    }

    await disposeConnection();
  }
};
