import crypto from 'node:crypto';

import type { Database } from '..';

export const DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS = 600;
export const DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS = 250;

export interface MigrationLockOptions {
  timeoutSeconds?: number;
  pollIntervalMs?: number;
}

interface KnexLockClient {
  pool?: { max?: unknown };
  acquireConnection(): Promise<unknown>;
  releaseConnection(connection: unknown): Promise<unknown>;
  acquireRawConnection?: () => Promise<unknown>;
  destroyRawConnection?: (connection: unknown) => Promise<unknown>;
}

export interface AdvisoryLockHandlers {
  lockName: string;
  acquire: (conn: unknown) => Promise<boolean | void>;
  release: (conn: unknown) => Promise<void>;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const formatErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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
 * Pins a dedicated database connection so session-scoped (MySQL `GET_LOCK`)
 * and transaction-scoped (PostgreSQL `pg_advisory_xact_lock` inside an open
 * transaction) advisory locks are acquired and released on the exact same
 * connection, always released in `finally` without masking errors thrown by
 * `fn`.
 *
 * If `acquire` returns `false`, `fn` runs without holding a lock and `release`
 * is skipped while still returning the pinned connection cleanly.
 *
 * When the Knex pool is configured with `max <= 2`, opens an out-of-pool raw
 * connection for the lock so holding it does not starve queries run by `fn`
 * (including migrations that run queries outside `trx`).
 */
export const runWithPinnedConnectionLock = async <T>(
  db: Database,
  { lockName, acquire, release }: AdvisoryLockHandlers,
  fn: () => Promise<T>
): Promise<T> => {
  const client = db.connection.client as KnexLockClient;
  const poolMax = typeof client.pool?.max === 'number' ? client.pool.max : undefined;
  const useRawConnection =
    poolMax !== undefined &&
    poolMax <= 2 &&
    typeof client.acquireRawConnection === 'function' &&
    typeof client.destroyRawConnection === 'function';

  const conn = useRawConnection
    ? await client.acquireRawConnection!()
    : await client.acquireConnection();

  let lockAcquired = false;
  let acquireError: unknown;
  let hasAcquireError = false;

  try {
    try {
      const acquired = await acquire(conn);
      lockAcquired = acquired !== false;
    } catch (error) {
      hasAcquireError = true;
      acquireError = error;
      throw error;
    }

    return await fn();
  } finally {
    let unlockError: unknown;
    let hasUnlockError = false;

    if (lockAcquired) {
      try {
        await release(conn);
      } catch (error) {
        hasUnlockError = true;
        unlockError = error;
        db.logger?.warn(
          `Failed to release migration lock "${lockName}": ${formatErrorMessage(error)}`
        );
      }
    }

    if (useRawConnection) {
      try {
        await client.destroyRawConnection!(conn);
      } catch (error) {
        db.logger?.warn(`Failed to close migration lock connection: ${formatErrorMessage(error)}`);
      }
    } else {
      const shouldDispose = hasUnlockError || hasAcquireError;
      if (shouldDispose && conn && typeof conn === 'object') {
        const disposeReason =
          (hasUnlockError ? unlockError : acquireError) ||
          new Error(
            hasUnlockError
              ? `Failed to release migration lock "${lockName}"`
              : `Failed to acquire migration lock "${lockName}"`
          );

        // Tarn's pool.release() returns the resource to the free list and only
        // invokes validate() on the next acquire or idle reap. Mark the
        // connection disposed so Tarn discards it, and destroy the raw socket
        // immediately so the database server releases any session-scoped lock
        // or rolls back any open lock transaction.
        (conn as { __knex__disposed?: unknown }).__knex__disposed = disposeReason;
        if (typeof client.destroyRawConnection === 'function') {
          try {
            await client.destroyRawConnection(conn);
          } catch {
            // Connection may already be closed; Tarn will discard it via __knex__disposed.
          }
        }
      }

      try {
        await client.releaseConnection(conn);
      } catch (error) {
        db.logger?.warn(
          `Failed to release migration lock connection: ${formatErrorMessage(error)}`
        );
      }
    }
  }
};
