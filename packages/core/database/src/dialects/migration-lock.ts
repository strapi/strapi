import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';

import type { Database } from '..';

export const SYNC_MIGRATION_LOCK_NAME = 'strapi_migrations';

export const DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS = 250;
export const DEFAULT_MIGRATION_LOCK_WAIT_LOG_INTERVAL_MS = 30_000;
export const DEFAULT_MYSQL_LOCK_KEEPALIVE_INTERVAL_MS = 30_000;
export const DEFAULT_MYSQL_LOCK_WAIT_TIMEOUT_SECONDS = 90;
export const DEFAULT_POSTGRES_LOCK_KEEPALIVE_INTERVAL_MS = 30_000;
export const DEFAULT_MIGRATION_LOCK_KEEPALIVE_SHUTDOWN_GRACE_MS = 2_000;
export const DEFAULT_MIGRATION_LOCK_POOL_PROBE_TIMEOUT_MS = 2_000;

/** Probe attempts before the pool is considered starved (a slow probe is not starvation). */
const POOL_PROBE_ATTEMPTS = 3;
export const DEFAULT_MIGRATION_LOCK_MAX_RECONNECTS = 5;
export const DEFAULT_MIGRATION_LOCK_RECONNECT_DELAY_MS = 1000;

export class MigrationLockTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationLockTimeoutError';
  }
}

export class MigrationLockLostError extends Error {
  readonly causeError?: unknown;

  constructor(lockName: string, causeError?: unknown) {
    super(
      causeError !== undefined
        ? `Lost migration lock "${lockName}" while running migrations: ${formatErrorMessage(
            causeError
          )}`
        : `Lost migration lock "${lockName}" while running migrations`
    );
    this.name = 'MigrationLockLostError';
    this.causeError = causeError;
  }
}

export class MigrationLockUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationLockUnsupportedError';
  }
}

export interface MigrationLockOptions {
  /**
   * When `false`, non-timeout lock acquisition errors (unsupported topology, pool starvation)
   * throw instead of falling back to unlocked execution. Defaults to `true`.
   */
  allowUnlocked?: boolean;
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
  keepAliveIntervalMs?: number;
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
const getUnsupportedLockReason = (client: KnexLockClient | undefined): string | undefined => {
  if (!client) {
    return 'the database client is unavailable';
  }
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
  timeoutMs?: number;
  shutdownGraceMs?: number;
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
  poolProbeTimeoutMs?: number;
  /**
   * Optional absolute deadline (ms since epoch) when an explicit timeoutSeconds
   * was requested, so mid-wait reconnects respect the timeout instead of sleeping
   * past it or failing open.
   */
  deadlineMs?: number;
  createTimeoutError?: () => MigrationLockTimeoutError;
}

const syncLockStorage = new AsyncLocalStorage<Map<Database, Set<string>>>();
const activeLockStorage = new AsyncLocalStorage<Map<Database, Map<string, () => void>>>();

export const isInsideSyncMigrationLock = (db: Database, lockName: string): boolean => {
  const store = syncLockStorage.getStore();
  return store?.get(db)?.has(lockName) ?? false;
};

/**
 * Throws `MigrationLockLostError` if the currently held migration lock was lost
 * mid-execution (for example due to a dropped connection or failed keepalive).
 * No-op when no pinned migration lock is active for `(db, lockName)`.
 */
export const assertMigrationLockHeld = (db: Database, lockName: string): void => {
  activeLockStorage.getStore()?.get(db)?.get(lockName)?.();
};

const resolveMigrationLockOptions = (
  db: Database
): { enabled: false } | { enabled: true; options: MigrationLockOptions } => {
  const setting = db.config?.settings?.migrationLock;

  if (!setting) {
    return { enabled: false };
  }

  if (setting === true) {
    return { enabled: true, options: {} };
  }

  if (setting.enabled === false) {
    return { enabled: false };
  }

  const options: MigrationLockOptions = {};
  if (setting.allowUnlocked !== undefined) {
    options.allowUnlocked = setting.allowUnlocked;
  }
  if (setting.timeoutSeconds !== undefined) {
    options.timeoutSeconds = setting.timeoutSeconds;
  }

  return { enabled: true, options };
};

export const isMigrationLockEnabled = (db: Database): boolean =>
  resolveMigrationLockOptions(db).enabled;

export interface NormalizedMigrationLockOptions {
  timeoutSeconds: number | undefined;
  pollIntervalMs: number;
  waitLogIntervalMs: number;
  keepAliveIntervalMs: number;
}

export const normalizeMigrationLockOptions = (
  options: MigrationLockOptions | undefined,
  defaultKeepAliveIntervalMs: number,
  {
    minKeepAliveIntervalMs = 0,
    maxKeepAliveIntervalMs,
  }: { minKeepAliveIntervalMs?: number; maxKeepAliveIntervalMs?: number } = {}
): NormalizedMigrationLockOptions => {
  const rawTimeoutSeconds = options?.timeoutSeconds;
  const timeoutSeconds =
    typeof rawTimeoutSeconds === 'number' && Number.isFinite(rawTimeoutSeconds)
      ? Math.max(0, rawTimeoutSeconds)
      : undefined;
  const rawPollIntervalMs = options?.pollIntervalMs ?? DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS;
  const pollIntervalMs =
    typeof rawPollIntervalMs === 'number' && Number.isFinite(rawPollIntervalMs)
      ? Math.max(0, Math.floor(rawPollIntervalMs))
      : DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS;
  const rawWaitLogIntervalMs =
    options?.waitLogIntervalMs ?? DEFAULT_MIGRATION_LOCK_WAIT_LOG_INTERVAL_MS;
  const waitLogIntervalMs =
    typeof rawWaitLogIntervalMs === 'number' && Number.isFinite(rawWaitLogIntervalMs)
      ? Math.max(0, Math.floor(rawWaitLogIntervalMs))
      : DEFAULT_MIGRATION_LOCK_WAIT_LOG_INTERVAL_MS;
  const rawKeepAliveIntervalMs = options?.keepAliveIntervalMs ?? defaultKeepAliveIntervalMs;
  let keepAliveIntervalMs =
    typeof rawKeepAliveIntervalMs === 'number' && Number.isFinite(rawKeepAliveIntervalMs)
      ? Math.max(minKeepAliveIntervalMs, Math.floor(rawKeepAliveIntervalMs))
      : defaultKeepAliveIntervalMs;
  if (maxKeepAliveIntervalMs !== undefined && keepAliveIntervalMs > 0) {
    keepAliveIntervalMs = Math.min(keepAliveIntervalMs, maxKeepAliveIntervalMs);
  }

  return { timeoutSeconds, pollIntervalMs, waitLogIntervalMs, keepAliveIntervalMs };
};

export interface MigrationLockWaiter {
  deadlineMs: number | undefined;
  createTimeoutError: (() => MigrationLockTimeoutError) | undefined;
  waitForNextPoll: () => Promise<void>;
}

/**
 * Tracks wait-deadline checks, periodic wait logging, and bounded polling sleeps
 * shared by PostgreSQL and MySQL dialect lock acquisition loops.
 */
export const createMigrationLockWaiter = ({
  db,
  dialectName,
  lockName,
  timeoutSeconds,
  pollIntervalMs,
  waitLogIntervalMs,
}: {
  db: Database;
  dialectName: string;
  lockName: string;
  timeoutSeconds: number | undefined;
  pollIntervalMs: number;
  waitLogIntervalMs: number;
}): MigrationLockWaiter => {
  const waitStartedAt = Date.now();
  let waitDeadline = Number.POSITIVE_INFINITY;
  if (timeoutSeconds !== undefined) {
    waitDeadline = timeoutSeconds <= 0 ? 0 : waitStartedAt + timeoutSeconds * 1000;
  }
  let nextLogAt =
    waitLogIntervalMs > 0 ? waitStartedAt + waitLogIntervalMs : Number.POSITIVE_INFINITY;

  const createTimeoutError =
    timeoutSeconds !== undefined
      ? () =>
          new MigrationLockTimeoutError(
            `Timed out after ${timeoutSeconds}s waiting for ${dialectName} migration lock "${lockName}"`
          )
      : undefined;

  return {
    deadlineMs: timeoutSeconds !== undefined ? waitDeadline : undefined,
    createTimeoutError,
    async waitForNextPoll() {
      const now = Date.now();
      if (now >= waitDeadline) {
        throw createTimeoutError!();
      }

      if (now >= nextLogAt) {
        const waitedSeconds = Math.floor((now - waitStartedAt) / 1000);
        db.logger?.info(
          `Waiting for ${dialectName} migration lock "${lockName}" (${waitedSeconds}s elapsed)...`
        );
        nextLogAt = now + waitLogIntervalMs;
      }

      const sleepMs =
        timeoutSeconds === undefined
          ? pollIntervalMs
          : Math.min(pollIntervalMs, Math.max(0, waitDeadline - now));
      await sleep(sleepMs);
    },
  };
};

/**
 * Runs `fn` while holding the dialect migration lock and marks `(db, lockName)`
 * in AsyncLocalStorage so nested migration provider calls within `schema.sync()`
 * reuse the outer lock instead of opening a second lock connection.
 *
 * No-op (runs `fn` directly without locking) when `db.config.settings.migrationLock`
 * is falsy or `{ enabled: false }`.
 */
export const runWithSyncMigrationLock = async <T>(
  db: Database,
  lockName: string,
  fn: () => Promise<T>
): Promise<T> => {
  const lockConfig = resolveMigrationLockOptions(db);
  if (!lockConfig.enabled) {
    return fn();
  }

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
    return db.dialect.withMigrationLock(lockName, runInsideScope, lockConfig.options);
  }

  return runInsideScope();
};

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

interface RawSocketLike {
  setKeepAlive?: (enable?: boolean, initialDelay?: number) => unknown;
  destroy?: () => unknown;
}

interface RawConnectionLike {
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  destroy?: () => unknown;
  stream?: RawSocketLike;
  connection?: { stream?: RawSocketLike };
}

const getRawSocket = (conn: unknown): RawSocketLike | undefined => {
  if (!conn || typeof conn !== 'object') {
    return undefined;
  }
  const connectionLike = conn as RawConnectionLike;
  return connectionLike.connection?.stream ?? connectionLike.stream;
};

const enableSocketKeepAlive = (conn: unknown, initialDelayMs = 30_000): void => {
  try {
    getRawSocket(conn)?.setKeepAlive?.(true, initialDelayMs);
  } catch {
    // Best effort; ignore drivers without a Node net.Socket.
  }
};

const forceDestroyRawSocket = (conn: unknown): void => {
  if (!conn || typeof conn !== 'object') {
    return;
  }
  const connectionLike = conn as RawConnectionLike;
  try {
    if (typeof connectionLike.destroy === 'function') {
      connectionLike.destroy();
      return;
    }
    getRawSocket(conn)?.destroy?.();
  } catch {
    // Best effort during forced teardown.
  }
};

class OperationTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperationTimeoutError';
  }
}

const runWithTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> => {
  // Prevent late unhandled rejections if the timeout wins the race.
  promise.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new OperationTimeoutError(timeoutMessage));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
};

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

const UNSUPPORTED_LOCK_SQL_STATES = new Set([
  '42501', // PostgreSQL insufficient_privilege
  '0A000', // PostgreSQL feature_not_supported
  '42883', // PostgreSQL undefined_function
]);

const UNSUPPORTED_LOCK_MYSQL_CODES = new Set([
  'ER_DBACCESS_DENIED_ERROR',
  'ER_ACCESS_DENIED_ERROR',
  'ER_TABLEACCESS_DENIED_ERROR',
  'ER_SPECIFIC_ACCESS_DENIED_ERROR',
  'ER_NOT_SUPPORTED_YET',
  'ER_SP_DOES_NOT_EXIST',
  'ER_PROCACCESS_DENIED_ERROR',
]);

const UNSUPPORTED_LOCK_MYSQL_ERRNOS = new Set([1044, 1045, 1142, 1227, 1235, 1305, 1370]);

const UNSUPPORTED_LOCK_MESSAGE_PATTERN =
  /pxc_strict_mode|prohibits use of get_lock|galera|wsrep|advisory lock.*(not supported|unsupported)|(permission denied|access denied|command denied|insufficient privilege|does not exist|not supported|unsupported).*(get_lock|pg_try_advisory\w*|advisory lock)|(get_lock|pg_try_advisory\w*|advisory lock).*(denied|does not exist|not supported|unsupported)/i;

const CONNECTION_LIMIT_MYSQL_CODES = new Set([
  'ER_CON_COUNT_ERROR',
  'ER_TOO_MANY_USER_CONNECTIONS',
  'ER_USER_LIMIT_REACHED',
]);

const CONNECTION_LIMIT_MYSQL_ERRNOS = new Set([1040, 1203, 1226]);

/**
 * True when the database refused a new connection because of its connection limit
 * (PostgreSQL `too_many_connections`, MySQL `max_connections` / `max_user_connections`).
 * Used only when the lock connection could not be opened at all: at that point this
 * instance holds nothing, so failing open matches `develop`.
 */
const isConnectionLimitError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const dbError = error as { code?: unknown; errno?: unknown; sqlState?: unknown };
  return (
    (typeof dbError.code === 'string' &&
      (CONNECTION_LIMIT_MYSQL_CODES.has(dbError.code) || dbError.code === '53300')) ||
    (typeof dbError.errno === 'number' && CONNECTION_LIMIT_MYSQL_ERRNOS.has(dbError.errno)) ||
    dbError.sqlState === '53300'
  );
};

export const isMigrationLockUnsupportedError = (error: unknown): boolean => {
  if (error instanceof MigrationLockUnsupportedError || isConnectionLimitError(error)) {
    return true;
  }

  if (error && typeof error === 'object') {
    const dbError = error as { code?: unknown; errno?: unknown; sqlState?: unknown };
    if (typeof dbError.code === 'string') {
      if (
        UNSUPPORTED_LOCK_SQL_STATES.has(dbError.code) ||
        UNSUPPORTED_LOCK_MYSQL_CODES.has(dbError.code)
      ) {
        return true;
      }
    }
    if (typeof dbError.sqlState === 'string' && UNSUPPORTED_LOCK_SQL_STATES.has(dbError.sqlState)) {
      return true;
    }
    if (typeof dbError.errno === 'number' && UNSUPPORTED_LOCK_MYSQL_ERRNOS.has(dbError.errno)) {
      return true;
    }
  }

  return UNSUPPORTED_LOCK_MESSAGE_PATTERN.test(formatErrorMessage(error));
};

const isPoolAcquireTimeoutError = (error: unknown): boolean =>
  /timeout acquiring a connection|pool is probably full/i.test(formatErrorMessage(error));

type PoolProbeOutcome = 'ok' | 'starved' | 'failed';

/**
 * Runs `SELECT 1` through the main pool. Returns 'starved' when it does not finish within
 * `timeoutMs` or the pool reports an acquire timeout. Any other error returns 'failed', so
 * the caller ignores it and fn() surfaces the real database error.
 */
const runPoolProbe = async (db: Database, timeoutMs: number): Promise<PoolProbeOutcome> => {
  const probe = Promise.resolve()
    .then(() => db.connection.raw('SELECT 1'))
    .then(
      (): PoolProbeOutcome => 'ok',
      (error: unknown): PoolProbeOutcome =>
        isPoolAcquireTimeoutError(error) ? 'starved' : 'failed'
    );

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      probe,
      new Promise<PoolProbeOutcome>((resolve) => {
        timer = setTimeout(() => resolve('starved'), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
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
      `Lost the connection while waiting for migration lock "${lockName}": ${formatErrorMessage(
        causeError
      )}`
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
    poolProbeTimeoutMs = DEFAULT_MIGRATION_LOCK_POOL_PROBE_TIMEOUT_MS,
    deadlineMs,
    createTimeoutError,
  }: AdvisoryLockHandlers,
  fn: () => Promise<T>
): Promise<T> => {
  const client = db.connection?.client as KnexLockClient | undefined;
  const unsupportedReason = getUnsupportedLockReason(client);
  if (unsupportedReason) {
    if (allowUnlocked === false) {
      throw new MigrationLockUnsupportedError(
        `Cannot acquire migration lock "${lockName}": ${unsupportedReason}.`
      );
    }

    db.logger?.warn(
      `Migration lock "${lockName}" is not used because ${unsupportedReason}; continuing without a distributed lock.`
    );
    return fn();
  }

  let conn: unknown;
  let hasConnection = false;
  let lockAcquired = false;
  let keepAliveTimer: ReturnType<typeof setInterval> | undefined;
  let keepAliveInFlight: Promise<void> | null = null;
  let monitoringLock = false;
  const lockState: { lostError: MigrationLockLostError | null } = { lostError: null };
  const keepAliveShutdownGraceMs =
    keepAlive?.shutdownGraceMs ?? DEFAULT_MIGRATION_LOCK_KEEPALIVE_SHUTDOWN_GRACE_MS;

  const markLockLost = (cause: unknown) => {
    if (lockState.lostError) {
      return;
    }
    const lostError = new MigrationLockLostError(lockName, cause);
    lockState.lostError = lostError;
    monitoringLock = false;
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = undefined;
    }
    db.logger?.error(lostError.message);
  };

  const onConnError = (error: unknown) => {
    if (monitoringLock) {
      markLockLost(error);
    }
  };

  const onConnEnd = () => {
    if (monitoringLock) {
      markLockLost(new Error('lock connection closed unexpectedly'));
    }
  };

  const attachConnectionListeners = (target: unknown) => {
    if (!target || typeof target !== 'object') {
      return;
    }
    const emitter = target as RawConnectionLike;
    if (typeof emitter.on !== 'function') {
      return;
    }
    emitter.on('error', onConnError);
    emitter.on('end', onConnEnd);
    emitter.on('close', onConnEnd);
  };

  const detachConnectionListeners = (target: unknown) => {
    if (!target || typeof target !== 'object') {
      return;
    }
    const emitter = target as RawConnectionLike;
    const remove = emitter.off?.bind(emitter) ?? emitter.removeListener?.bind(emitter);
    if (!remove) {
      return;
    }
    remove('error', onConnError);
    remove('end', onConnEnd);
    remove('close', onConnEnd);
  };

  const disposeConnection = async () => {
    if (!hasConnection) {
      return;
    }

    const activeConn = conn;
    hasConnection = false;
    conn = undefined;

    try {
      await client!.destroyRawConnection!(activeConn);
    } catch (error) {
      db.logger?.warn(`Failed to close migration lock connection: ${formatErrorMessage(error)}`);
    } finally {
      detachConnectionListeners(activeConn);
    }
  };

  let wasWaiting = false;
  // Reconnects since the last poll that confirmed another instance holds the lock.
  let consecutiveReconnects = 0;
  const acquireHooks: AdvisoryLockAcquireHooks = {
    onWaiting() {
      wasWaiting = true;
      consecutiveReconnects = 0;
    },
  };

  const throwWaitTimeout = (): never => {
    throw (
      createTimeoutError?.() ??
      new MigrationLockTimeoutError(
        `Timed out waiting for migration lock "${lockName}" after connection loss.`
      )
    );
  };

  for (;;) {
    let acquiredRawConnection = false;
    try {
      conn = await client!.acquireRawConnection!();
      hasConnection = true;
      acquiredRawConnection = true;
      // Attach immediately so async socket errors during acquire polling or pool
      // probing cannot surface as uncaught EventEmitter 'error' crashes.
      attachConnectionListeners(conn);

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

      // Only fail open when the server/proxy explicitly indicates advisory locks are
      // unsupported or denied (e.g. PXC strict mode, Galera, permission denied), or when
      // the connection itself was refused by the connection limit before any holder was
      // seen. Other connection errors (ECONNRESET/ECONNREFUSED, ...) are retried using
      // the reconnect budget and then thrown instead of running unlocked.
      const failOpenError = acquiredRawConnection
        ? isMigrationLockUnsupportedError(error)
        : isConnectionLimitError(error);
      if (!wasWaiting && failOpenError) {
        if (allowUnlocked === false) {
          throw error;
        }

        db.logger?.warn(
          `Could not acquire migration lock "${lockName}" (${formatErrorMessage(
            error
          )}); continuing without a distributed lock.`
        );

        return fn();
      }

      if (wasWaiting && deadlineMs !== undefined && Date.now() >= deadlineMs) {
        throwWaitTimeout();
      }

      if (consecutiveReconnects < maxReconnects) {
        consecutiveReconnects += 1;
        db.logger?.warn(
          `${formatErrorMessage(error)}; reconnecting (${consecutiveReconnects}/${maxReconnects}).`
        );
        const sleepMs =
          !wasWaiting || deadlineMs === undefined
            ? reconnectDelayMs
            : Math.min(reconnectDelayMs, Math.max(0, deadlineMs - Date.now()));
        await sleep(sleepMs);
        if (wasWaiting && deadlineMs !== undefined && Date.now() >= deadlineMs) {
          throwWaitTimeout();
        }
        continue;
      }

      throw error;
    }
  }

  if (!lockAcquired) {
    await disposeConnection();
    return fn();
  }

  monitoringLock = true;
  enableSocketKeepAlive(conn);

  // Probe the main pool before starting migrations: if holding the lock connection
  // starves the pool (e.g. a transaction-mode pooler with default_pool_size = 1),
  // release the lock before any migration runs and fall back to unlocked (or throw
  // when allowUnlocked is false). A single slow probe (e.g. a cold pool opening a new
  // TLS connection) is retried so it cannot release a healthy lock.
  if (poolProbeTimeoutMs > 0 && typeof db.connection?.raw === 'function') {
    let probeTimedOut = false;
    for (let attempt = 1; attempt <= POOL_PROBE_ATTEMPTS; attempt += 1) {
      const outcome = await runPoolProbe(db, poolProbeTimeoutMs);
      if (outcome !== 'starved') {
        probeTimedOut = false;
        break;
      }
      probeTimedOut = true;
    }

    if (probeTimedOut) {
      monitoringLock = false;
      try {
        await release(conn);
      } catch (releaseError) {
        db.logger?.warn(
          `Failed to release migration lock "${lockName}" after pool probe timeout: ${formatErrorMessage(
            releaseError
          )}`
        );
      }
      await disposeConnection();

      if (allowUnlocked === false) {
        throw new MigrationLockUnsupportedError(
          `Cannot acquire migration lock "${lockName}": holding the lock connection starved the database connection pool (for example a transaction-mode pooler with default_pool_size = 1).`
        );
      }

      db.logger?.warn(
        `Migration lock "${lockName}" starved the database connection pool (for example a transaction-mode pooler with default_pool_size = 1); releasing the lock and continuing without a distributed lock.`
      );
      return fn();
    }
  }

  let keepAliveTimedOut = false;
  if (keepAlive && keepAlive.intervalMs > 0) {
    const keepAliveTimeoutMs = keepAlive.timeoutMs ?? keepAlive.intervalMs;
    keepAliveTimer = setInterval(() => {
      if (!monitoringLock || keepAliveInFlight) {
        return;
      }

      const pingPromise = Promise.resolve().then(() => keepAlive.ping(conn));
      const timeoutMessage = `Timed out after ${keepAliveTimeoutMs}ms waiting for migration lock keepalive ping`;
      const guardedPing =
        keepAliveTimeoutMs > 0
          ? runWithTimeout(pingPromise, keepAliveTimeoutMs, timeoutMessage)
          : pingPromise;

      keepAliveInFlight = guardedPing
        .catch((error) => {
          if (!monitoringLock) {
            return;
          }
          if (error instanceof OperationTimeoutError) {
            keepAliveTimedOut = true;
          }
          markLockLost(error);
        })
        .finally(() => {
          keepAliveInFlight = null;
        });
    }, keepAlive.intervalMs);
    keepAliveTimer.unref?.();
  }

  const runWithActiveLock = <R>(work: () => Promise<R>): Promise<R> => {
    const existing = activeLockStorage.getStore();
    const next = new Map<Database, Map<string, () => void>>();
    if (existing) {
      for (const [k, v] of existing.entries()) {
        next.set(k, new Map(v));
      }
    }
    const dbChecks = next.get(db) ?? new Map<string, () => void>();
    dbChecks.set(lockName, () => {
      if (lockState.lostError) {
        throw lockState.lostError;
      }
    });
    next.set(db, dbChecks);

    return activeLockStorage.run(next, work);
  };

  let result!: T;
  try {
    result = await runWithActiveLock(fn);
  } finally {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = undefined;
    }

    // Let any in-flight keepalive ping finish while monitoringLock is still true so
    // lock loss detected right as fn() completes is not silently dropped.
    let keepAliveHung = false;
    if (keepAliveInFlight) {
      try {
        await runWithTimeout(
          keepAliveInFlight,
          keepAliveShutdownGraceMs,
          'Timed out waiting for migration lock keepalive ping to finish during release'
        );
      } catch {
        keepAliveHung = true;
      }
    }

    monitoringLock = false;

    if (hasConnection && !lockState.lostError && !keepAliveHung) {
      try {
        await release(conn);
      } catch (error) {
        db.logger?.warn(
          `Failed to release migration lock "${lockName}": ${formatErrorMessage(error)}`
        );
      }
    }

    if (keepAliveHung || keepAliveTimedOut) {
      const hungConn = conn;
      forceDestroyRawSocket(hungConn);
      await runWithTimeout(
        disposeConnection(),
        keepAliveShutdownGraceMs,
        'Timed out disposing hung migration lock connection'
      ).catch(() => {
        hasConnection = false;
        conn = undefined;
        detachConnectionListeners(hungConn);
      });
    } else {
      await disposeConnection();
    }
  }

  if (lockState.lostError) {
    throw lockState.lostError;
  }

  return result;
};
