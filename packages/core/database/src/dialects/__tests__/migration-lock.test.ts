import { EventEmitter } from 'node:events';

import { Database, errors } from '../..';
import PostgresDialect from '../postgresql';
import MysqlDialect from '../mysql';
import SqliteDialect from '../sqlite';
import {
  MigrationLockConnectionLostError,
  MigrationLockLostError,
  MigrationLockTimeoutError,
  MigrationLockUnsupportedError,
  assertMigrationLockHeld,
  getMysqlLockName,
  getPostgresAdvisoryLockKeys,
  isInsideSyncMigrationLock,
  isMigrationLockUnsupportedError,
  normalizeMigrationLockOptions,
  parseMysqlLockResult,
  runWithPinnedConnectionLock,
  runWithSyncMigrationLock,
  sleep,
} from '../migration-lock';

interface RawCall {
  sql: string;
  bindings: unknown[];
  conn: unknown;
}

const createMockDb = (options?: {
  schema?: string;
  database?: string;
  poolMax?: number;
  hasRawConnectionMethods?: boolean;
  onRaw?: (sql: string, bindings: unknown[], conn: unknown) => Promise<unknown> | unknown;
  acquireRawConnectionImpl?: () => Promise<unknown>;
}) => {
  const calls: RawCall[] = [];
  const pooledConn = { __knexUid: 'pooled-1' };
  const rawConn = { __knexUid: 'raw-1' };
  const hasDatabaseOption = options !== undefined && 'database' in options;
  const hasRawConnectionMethods = options?.hasRawConnectionMethods ?? true;

  const client: Record<string, unknown> = {
    connectionSettings: {
      database: hasDatabaseOption ? options.database : 'strapi_db',
      schema: options?.schema,
    },
    pool: options?.poolMax !== undefined ? { max: options.poolMax } : { max: 10 },
    acquireConnection: jest.fn().mockResolvedValue(pooledConn),
    releaseConnection: jest.fn().mockResolvedValue(undefined),
  };

  if (hasRawConnectionMethods) {
    client.acquireRawConnection = options?.acquireRawConnectionImpl
      ? jest.fn(options.acquireRawConnectionImpl)
      : jest.fn().mockResolvedValue(rawConn);
    client.destroyRawConnection = jest.fn().mockResolvedValue(undefined);
  }

  const connection = {
    client,
    raw: jest.fn((sql: string, bindings: unknown[] = []) => ({
      connection: jest.fn(async (conn: unknown) => {
        calls.push({ sql, bindings, conn });
        if (options?.onRaw) {
          return options.onRaw(sql, bindings, conn);
        }
        return undefined;
      }),
    })),
  };

  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };

  const db = {
    connection,
    logger,
    getSchemaName: jest.fn(() => options?.schema),
  } as any;

  return { db, client, calls, pooledConn, rawConn, logger };
};

const defaultPostgresOnRaw = async (sql: string) => {
  if (sql.includes('pg_try_advisory_xact_lock')) {
    return { rows: [{ acquired: true }] };
  }
  return { rows: [] };
};

const expectedPostgresOptionalSettingsSql = [
  'SAVEPOINT strapi_migration_lock_settings',
  "SET LOCAL idle_in_transaction_session_timeout = '0'",
  'RELEASE SAVEPOINT strapi_migration_lock_settings',
  'SAVEPOINT strapi_migration_lock_settings',
  "SELECT set_config('transaction_timeout', '0', true) WHERE current_setting('transaction_timeout', true) IS NOT NULL",
  'RELEASE SAVEPOINT strapi_migration_lock_settings',
  'SAVEPOINT strapi_migration_lock_settings',
  'SET LOCAL tcp_keepalives_idle = 60',
  'RELEASE SAVEPOINT strapi_migration_lock_settings',
  'SAVEPOINT strapi_migration_lock_settings',
  'SET LOCAL tcp_keepalives_interval = 10',
  'RELEASE SAVEPOINT strapi_migration_lock_settings',
  'SAVEPOINT strapi_migration_lock_settings',
  'SET LOCAL tcp_keepalives_count = 6',
  'RELEASE SAVEPOINT strapi_migration_lock_settings',
];

describe('migration lock helpers', () => {
  it('derives deterministic signed 32-bit integer pairs for PostgreSQL keys', () => {
    const a = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');
    const b = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');
    const c = getPostgresAdvisoryLockKeys('strapi:custom:strapi_migrations');

    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    for (const part of a) {
      expect(Number.isInteger(part)).toBe(true);
      expect(part).toBeGreaterThanOrEqual(-2147483648);
      expect(part).toBeLessThanOrEqual(2147483647);
    }
  });

  it('derives database-scoped MySQL lock names within the 64-character limit', () => {
    const longDb = 'a'.repeat(100);
    const longLock = 'b'.repeat(100);
    const nameA = getMysqlLockName(longDb, longLock);
    const nameB = getMysqlLockName('other_db', longLock);

    expect(nameA.length).toBeLessThanOrEqual(64);
    expect(nameA).toMatch(/^strapi_mig_[a-f0-9]{32}$/);
    expect(nameA).not.toEqual(nameB);
  });

  it('normalizes MySQL GET_LOCK return values across driver types', () => {
    expect(parseMysqlLockResult(1)).toBe(1);
    expect(parseMysqlLockResult('1')).toBe(1);
    expect(parseMysqlLockResult(true)).toBe(1);
    expect(parseMysqlLockResult(BigInt(1))).toBe(1);

    expect(parseMysqlLockResult(0)).toBe(0);
    expect(parseMysqlLockResult('0')).toBe(0);
    expect(parseMysqlLockResult(false)).toBe(0);
    expect(parseMysqlLockResult(BigInt(0))).toBe(0);

    expect(parseMysqlLockResult(null)).toBeNull();
    expect(parseMysqlLockResult(undefined)).toBeNull();
    expect(parseMysqlLockResult('')).toBeNull();
  });

  it('reuses the outer sync migration lock scope without acquiring twice', async () => {
    const withMigrationLock = jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn());
    const db = {
      config: { settings: { migrationLock: true } },
      dialect: { withMigrationLock },
    } as any;

    expect(isInsideSyncMigrationLock(db, 'strapi_migrations')).toBe(false);

    await runWithSyncMigrationLock(db, 'strapi_migrations', async () => {
      expect(isInsideSyncMigrationLock(db, 'strapi_migrations')).toBe(true);
      await runWithSyncMigrationLock(db, 'strapi_migrations', async () => {
        expect(isInsideSyncMigrationLock(db, 'strapi_migrations')).toBe(true);
      });
    });

    expect(isInsideSyncMigrationLock(db, 'strapi_migrations')).toBe(false);
    expect(withMigrationLock).toHaveBeenCalledTimes(1);
  });

  it('skips locking when settings.migrationLock is unset, false, or { enabled: false }', async () => {
    for (const migrationLock of [undefined, false, { enabled: false }]) {
      const withMigrationLock = jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn());
      const db = {
        config: { settings: { migrationLock } },
        dialect: { withMigrationLock },
      } as any;

      const result = await runWithSyncMigrationLock(db, 'strapi_migrations', async () => 'ran');
      expect(result).toBe('ran');
      expect(withMigrationLock).not.toHaveBeenCalled();
    }
  });

  it('forwards allowUnlocked and timeoutMs from settings.migrationLock object', async () => {
    const withMigrationLock = jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn());
    const db = {
      config: {
        settings: {
          migrationLock: { enabled: true, allowUnlocked: false, timeoutMs: 45_000 },
        },
      },
      dialect: { withMigrationLock },
    } as any;

    await runWithSyncMigrationLock(db, 'strapi_migrations', async () => 'ok');

    expect(withMigrationLock).toHaveBeenCalledWith('strapi_migrations', expect.any(Function), {
      allowUnlocked: false,
      timeoutMs: 45_000,
    });
  });

  it('enables locking when settings.migrationLock is an object with enabled omitted', async () => {
    for (const migrationLock of [{}, { allowUnlocked: false }]) {
      const withMigrationLock = jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn());
      const db = {
        config: { settings: { migrationLock } },
        dialect: { withMigrationLock },
      } as any;

      await runWithSyncMigrationLock(db, 'strapi_migrations', async () => 'ok');
      expect(withMigrationLock).toHaveBeenCalledTimes(1);
    }
  });

  it('rethrows MigrationLockUnsupportedError directly when allowUnlocked is false', async () => {
    const { db, client, rawConn, logger } = createMockDb();
    const acquireError = new MigrationLockUnsupportedError('GET_LOCK refused');
    const fn = jest.fn();

    await expect(
      runWithPinnedConnectionLock(
        db,
        {
          lockName: 'strapi_migrations',
          allowUnlocked: false,
          async acquire() {
            throw acquireError;
          },
          async release() {
            // noop
          },
        },
        fn
      )
    ).rejects.toBe(acquireError);

    expect(fn).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('wraps raw unsupported driver errors in MigrationLockUnsupportedError with cause when allowUnlocked is false', async () => {
    const { db, client, rawConn, logger } = createMockDb();
    const driverError = Object.assign(
      new Error('permission denied for function pg_try_advisory_xact_lock'),
      { code: '42501' }
    );
    const fn = jest.fn();

    let caught: unknown;
    try {
      await runWithPinnedConnectionLock(
        db,
        {
          lockName: 'strapi_migrations',
          allowUnlocked: false,
          async acquire() {
            throw driverError;
          },
          async release() {
            // noop
          },
        },
        fn
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MigrationLockUnsupportedError);
    expect(caught).toBeInstanceOf(errors.DatabaseError);
    expect((caught as Error).cause).toBe(driverError);
    expect(fn).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('exports lock error classes under errors extending DatabaseError with standard cause', () => {
    const rootCause = new Error('socket reset');
    const timeoutErr = new errors.MigrationLockTimeoutError('timed out', { cause: rootCause });
    const lostErr = new errors.MigrationLockLostError('strapi_migrations', rootCause);
    const unsupportedErr = new errors.MigrationLockUnsupportedError('unsupported', {
      cause: rootCause,
    });
    const connLostErr = new errors.MigrationLockConnectionLostError('strapi_migrations', rootCause);

    expect(timeoutErr).toBeInstanceOf(errors.DatabaseError);
    expect(timeoutErr).toBeInstanceOf(MigrationLockTimeoutError);
    expect(timeoutErr.cause).toBe(rootCause);

    expect(lostErr).toBeInstanceOf(errors.DatabaseError);
    expect(lostErr).toBeInstanceOf(MigrationLockLostError);
    expect(lostErr.cause).toBe(rootCause);

    expect(unsupportedErr).toBeInstanceOf(errors.DatabaseError);
    expect(unsupportedErr).toBeInstanceOf(MigrationLockUnsupportedError);
    expect(unsupportedErr.cause).toBe(rootCause);

    expect(connLostErr).toBeInstanceOf(errors.DatabaseError);
    expect(connLostErr).toBeInstanceOf(MigrationLockConnectionLostError);
    expect(connLostErr.cause).toBe(rootCause);
  });

  it('rejects with MigrationLockLostError without running fn when socket drops right as acquire resolves', async () => {
    const emitter = new EventEmitter();
    const { db, client, logger } = createMockDb({
      async acquireRawConnectionImpl() {
        return emitter;
      },
    });
    const fn = jest.fn().mockResolvedValue('ran-without-lock');
    const socketError = new Error('ECONNRESET');

    let caught: unknown;
    try {
      await runWithPinnedConnectionLock(
        db,
        {
          lockName: 'strapi_migrations',
          async acquire(conn) {
            // Simulate socket error firing after the lock query succeeded but before monitoringLock turns on.
            (conn as EventEmitter).emit('error', socketError);
            return true;
          },
          async release() {
            // noop
          },
        },
        fn
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MigrationLockLostError);
    expect((caught as Error).cause).toBe(socketError);
    expect(fn).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Lost migration lock'));
    expect(client.destroyRawConnection).toHaveBeenCalledWith(emitter);
  });

  it('evaluates isMigrationLockUnsupportedError in linear time on adversarial repeated tokens', () => {
    const adversarial = new Error(`${'get_lock '.repeat(20_000)}ok`);
    const start = Date.now();
    expect(isMigrationLockUnsupportedError(adversarial)).toBe(false);
    expect(Date.now() - start).toBeLessThan(200);
  });

  it('keeps retrying reconnects when acquireRawConnection fails transiently after a mid-wait drop', async () => {
    let connectAttempts = 0;
    let polls = 0;
    const { db, client, logger } = createMockDb({
      async acquireRawConnectionImpl() {
        connectAttempts += 1;
        if (connectAttempts === 2) {
          throw new Error('ECONNREFUSED');
        }
        return { __knexUid: `raw-${connectAttempts}` };
      },
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          polls += 1;
          if (polls === 1) {
            return { rows: [{ acquired: false }] };
          }
          if (polls === 2) {
            throw new Error('Client has encountered a connection error and is not queryable');
          }
          return { rows: [{ acquired: true }] };
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-locked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn, {
      pollIntervalMs: 1,
      reconnectDelayMs: 1,
      waitLogIntervalMs: 0,
    });

    expect(result).toBe('ran-locked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (1/5)'));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (2/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it.each([
    {
      name: 'connectionConfigProvider',
      configure(client: Record<string, unknown>) {
        client.connectionConfigProvider = jest.fn();
      },
    },
    {
      name: 'an external connectionPool',
      configure(client: Record<string, unknown>) {
        client.config = { connectionPool: {} };
      },
    },
  ])(
    'skips the lock with a warning when $name is configured, without touching the pool',
    async ({ configure }) => {
      const { db, client, calls, logger } = createMockDb({ onRaw: defaultPostgresOnRaw });
      configure(client);
      const dialect = new PostgresDialect(db);
      const fn = jest.fn().mockResolvedValue('ok');

      const result = await dialect.withMigrationLock('strapi_migrations', fn);

      expect(result).toBe('ok');
      expect(fn).toHaveBeenCalledTimes(1);
      expect(client.acquireRawConnection).not.toHaveBeenCalled();
      expect(client.acquireConnection).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('continuing without a distributed lock')
      );
    }
  );

  it('rethrows instead of skipping the lock when allowUnlocked is false and a pool is external', async () => {
    const { db, client } = createMockDb({ onRaw: defaultPostgresOnRaw });
    client.connectionConfigProvider = jest.fn();
    const fn = jest.fn();

    await expect(
      runWithPinnedConnectionLock(
        db,
        {
          lockName: 'strapi_migrations',
          allowUnlocked: false,
          acquire: async () => true,
          release: async () => undefined,
        },
        fn
      )
    ).rejects.toThrow('a dynamic connection configuration is configured');

    expect(fn).not.toHaveBeenCalled();
  });

  it('resets the reconnect budget after each poll that confirms another instance holds the lock', async () => {
    // Seven connection drops in total, each one preceded by a poll that saw the lock held.
    // More than maxReconnects overall, but never more than one in a row.
    let polls = 0;
    const { db, client, logger } = createMockDb({
      onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          polls += 1;
          if (polls >= 13) {
            return { rows: [{ acquired: true }] };
          }
          if (polls % 2 === 1) {
            return { rows: [{ acquired: false }] };
          }
          throw new Error('Client has encountered a connection error and is not queryable');
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-locked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn, {
      pollIntervalMs: 1,
      reconnectDelayMs: 1,
      waitLogIntervalMs: 0,
    });

    expect(result).toBe('ran-locked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(7);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (1/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('reconnecting (2/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it('treats a ROLLBACK failure after the lock was seen held as a lost connection and reconnects', async () => {
    let rollbacks = 0;
    let polls = 0;
    const { db, client, logger } = createMockDb({
      onRaw(sql) {
        if (sql === 'ROLLBACK') {
          rollbacks += 1;
          if (rollbacks === 1) {
            throw new Error('Client has encountered a connection error and is not queryable');
          }
          return undefined;
        }
        if (sql.includes('pg_try_advisory_xact_lock')) {
          polls += 1;
          return { rows: [{ acquired: polls > 1 }] };
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-locked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn, {
      pollIntervalMs: 1,
      reconnectDelayMs: 1,
      waitLogIntervalMs: 0,
    });

    expect(result).toBe('ran-locked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (1/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it('throws MigrationLockLostError at checkpoints and on completion when a keepalive ping fails mid-run', async () => {
    const { db, logger } = createMockDb();
    const release = jest.fn().mockResolvedValue(undefined);
    let checkpointError: unknown;

    await expect(
      runWithPinnedConnectionLock(
        db,
        {
          lockName: 'strapi_migrations',
          acquire: async () => true,
          release,
          keepAlive: {
            intervalMs: 5,
            async ping() {
              throw new Error('terminating connection due to administrator command');
            },
          },
        },
        async () => {
          await sleep(25);
          try {
            assertMigrationLockHeld(db, 'strapi_migrations');
          } catch (err) {
            checkpointError = err;
            throw err;
          }
        }
      )
    ).rejects.toThrow(MigrationLockLostError);

    expect(checkpointError).toBeInstanceOf(MigrationLockLostError);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Lost migration lock "strapi_migrations"')
    );
    expect(release).not.toHaveBeenCalled();
  });

  it('throws MigrationLockLostError on completion even when the callback does not hit a checkpoint', async () => {
    const { db, logger } = createMockDb();

    await expect(
      runWithPinnedConnectionLock(
        db,
        {
          lockName: 'strapi_migrations',
          acquire: async () => true,
          release: async () => undefined,
          keepAlive: {
            intervalMs: 5,
            async ping() {
              throw new Error('server closed the connection unexpectedly');
            },
          },
        },
        async () => {
          await sleep(25);
          return 'finished';
        }
      )
    ).rejects.toThrow(MigrationLockLostError);

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Lost migration lock "strapi_migrations"')
    );
  });

  it('marks the lock lost when a keepalive ping hangs past its timeout, and force-destroys the hung socket in finally without hanging shutdown', async () => {
    const destroy = jest.fn();
    const hangingConn = { __knexUid: 'raw-hung', destroy };
    const { db, client, logger } = createMockDb({
      acquireRawConnectionImpl: async () => hangingConn,
    });
    const release = jest.fn().mockResolvedValue(undefined);

    await expect(
      runWithPinnedConnectionLock(
        db,
        {
          lockName: 'strapi_migrations',
          acquire: async () => true,
          release,
          keepAlive: {
            intervalMs: 5,
            timeoutMs: 10,
            shutdownGraceMs: 20,
            ping() {
              return new Promise<void>(() => {
                // intentionally never settles
              });
            },
          },
        },
        async () => {
          await sleep(40);
          return 'done';
        }
      )
    ).rejects.toThrow(MigrationLockLostError);

    expect(destroy).toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(client.destroyRawConnection).toHaveBeenCalledWith(hangingConn);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Timed out after 10ms waiting for migration lock keepalive ping')
    );
  });

  it('marks the lock lost immediately when the raw lock connection emits an error mid-run', async () => {
    const emitterConn = new EventEmitter();
    const { db, logger } = createMockDb({
      acquireRawConnectionImpl: async () => emitterConn,
    });
    const release = jest.fn().mockResolvedValue(undefined);

    await expect(
      runWithPinnedConnectionLock(
        db,
        {
          lockName: 'strapi_migrations',
          acquire: async () => true,
          release,
        },
        async () => {
          emitterConn.emit('error', new Error('ECONNRESET'));
          assertMigrationLockHeld(db, 'strapi_migrations');
        }
      )
    ).rejects.toThrow(MigrationLockLostError);

    expect(release).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('ECONNRESET'));
    expect(emitterConn.listenerCount('error')).toBe(0);
    expect(emitterConn.listenerCount('end')).toBe(0);
    expect(emitterConn.listenerCount('close')).toBe(0);
  });
});

describe('PostgresDialect.withMigrationLock', () => {
  it('uses an out-of-pool raw connection, sets READ COMMITTED, transaction_timeout, idle timeout and TCP keepalives, acquires pg_try_advisory_xact_lock, and commits', async () => {
    const { db, client, calls, rawConn } = createMockDb({
      schema: 'app_schema',
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);
    const [key1, key2] = getPostgresAdvisoryLockKeys('strapi:app_schema:strapi_migrations');

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ok');

    expect(result).toBe('ok');
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(1);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    expect(client.acquireConnection).not.toHaveBeenCalled();
    expect(calls).toEqual([
      { sql: 'BEGIN ISOLATION LEVEL READ COMMITTED', bindings: [], conn: rawConn },
      {
        sql: `SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired, pg_is_in_recovery() AS standby`,
        bindings: [],
        conn: rawConn,
      },
      ...expectedPostgresOptionalSettingsSql.map((sql) => ({ sql, bindings: [], conn: rawConn })),
      { sql: 'COMMIT', bindings: [], conn: rawConn },
    ]);
  });

  it('polls pg_try_advisory_xact_lock until acquired and logs periodically while waiting', async () => {
    let attempts = 0;
    const { db, calls, rawConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          attempts += 1;
          return { rows: [{ acquired: attempts >= 3 }] };
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const [key1, key2] = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');
    const tryLockSql = `SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired, pg_is_in_recovery() AS standby`;

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'acquired', {
      pollIntervalMs: 5,
      waitLogIntervalMs: 1,
    });

    expect(result).toBe('acquired');
    expect(attempts).toBe(3);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Waiting for PostgreSQL migration lock "strapi_migrations"')
    );
    expect(calls).toEqual([
      { sql: 'BEGIN ISOLATION LEVEL READ COMMITTED', bindings: [], conn: rawConn },
      { sql: tryLockSql, bindings: [], conn: rawConn },
      { sql: 'ROLLBACK', bindings: [], conn: rawConn },
      { sql: 'BEGIN ISOLATION LEVEL READ COMMITTED', bindings: [], conn: rawConn },
      { sql: tryLockSql, bindings: [], conn: rawConn },
      { sql: 'ROLLBACK', bindings: [], conn: rawConn },
      { sql: 'BEGIN ISOLATION LEVEL READ COMMITTED', bindings: [], conn: rawConn },
      { sql: tryLockSql, bindings: [], conn: rawConn },
      ...expectedPostgresOptionalSettingsSql.map((sql) => ({ sql, bindings: [], conn: rawConn })),
      { sql: 'COMMIT', bindings: [], conn: rawConn },
    ]);
  });

  it('rolls back, closes connection, and throws MigrationLockTimeoutError when explicit timeoutMs is exceeded', async () => {
    let attempts = 0;
    const { db, client, calls, rawConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          attempts += 1;
          return { rows: [{ acquired: false }] };
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn();

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, {
        timeoutMs: 30,
        pollIntervalMs: 5,
      })
    ).rejects.toThrow(MigrationLockTimeoutError);

    expect(fn).not.toHaveBeenCalled();
    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(calls[calls.length - 1]).toEqual({
      sql: 'ROLLBACK',
      bindings: [],
      conn: rawConn,
    });
    expect(calls.some((c) => c.sql === 'COMMIT')).toBe(false);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('performs a single pg_try_advisory_xact_lock attempt when timeoutMs is 0 and lock is acquired', async () => {
    const { db, client, calls, rawConn } = createMockDb({
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);
    const [key1, key2] = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ok', {
      timeoutMs: 0,
    });

    expect(result).toBe('ok');
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    expect(calls).toEqual([
      { sql: 'BEGIN ISOLATION LEVEL READ COMMITTED', bindings: [], conn: rawConn },
      {
        sql: `SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired, pg_is_in_recovery() AS standby`,
        bindings: [],
        conn: rawConn,
      },
      ...expectedPostgresOptionalSettingsSql.map((sql) => ({ sql, bindings: [], conn: rawConn })),
      { sql: 'COMMIT', bindings: [], conn: rawConn },
    ]);
  });

  it('rolls back and throws MigrationLockTimeoutError without calling callback when timeoutMs is 0 and lock is held', async () => {
    const { db, client, calls, rawConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          return { rows: [{ acquired: false }] };
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const [key1, key2] = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');
    const fn = jest.fn();

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, { timeoutMs: 0 })
    ).rejects.toThrow(
      'Timed out after 0ms waiting for PostgreSQL migration lock "strapi_migrations"'
    );

    expect(fn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.sql)).toEqual([
      'BEGIN ISOLATION LEVEL READ COMMITTED',
      `SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired, pg_is_in_recovery() AS standby`,
      'ROLLBACK',
    ]);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('sends SHOW transaction_isolation keepalive pings while the PostgreSQL lock is held', async () => {
    const { db, calls } = createMockDb({
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);

    const result = await dialect.withMigrationLock(
      'strapi_migrations',
      async () => {
        await sleep(30);
        return 'kept-alive';
      },
      { keepAliveIntervalMs: 5 }
    );

    expect(result).toBe('kept-alive');
    expect(
      calls.filter((c) => c.sql === 'SHOW transaction_isolation').length
    ).toBeGreaterThanOrEqual(1);
  });

  it('respects timeoutMs deadline during mid-wait reconnects instead of sleeping past it', async () => {
    let polls = 0;
    const { db } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          polls += 1;
          if (polls === 1) {
            return { rows: [{ acquired: false }] };
          }
          throw new Error('Client has encountered a connection error and is not queryable');
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn();
    const start = Date.now();

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, {
        timeoutMs: 40,
        pollIntervalMs: 5,
        reconnectDelayMs: 5_000,
      })
    ).rejects.toThrow(MigrationLockTimeoutError);

    expect(Date.now() - start).toBeLessThan(500);
    expect(fn).not.toHaveBeenCalled();
  });

  it('fails open with a warning and runs callback unlocked when a non-timeout error occurs during lock acquisition', async () => {
    const { db, client, calls, rawConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          throw new Error('permission denied for function pg_try_advisory_xact_lock');
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-unlocked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn);

    expect(result).toBe('ran-unlocked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
    expect(calls[calls.length - 1]).toEqual({
      sql: 'ROLLBACK',
      bindings: [],
      conn: rawConn,
    });
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('keeps the advisory lock when an optional session setting is rejected, by rolling back to the savepoint', async () => {
    const { db, client, calls, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.startsWith('SET LOCAL tcp_keepalives_idle')) {
          throw new Error('permission denied to set parameter "tcp_keepalives_idle"');
        }
        if (sql.includes('pg_try_advisory_xact_lock')) {
          return { rows: [{ acquired: true }] };
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const [key1, key2] = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');
    const fn = jest.fn().mockResolvedValue('ran-locked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn);

    expect(result).toBe('ran-locked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not apply optional PostgreSQL migration lock settings')
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
    expect(calls.map((c) => c.sql)).toEqual([
      'BEGIN ISOLATION LEVEL READ COMMITTED',
      `SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired, pg_is_in_recovery() AS standby`,
      'SAVEPOINT strapi_migration_lock_settings',
      "SET LOCAL idle_in_transaction_session_timeout = '0'",
      'RELEASE SAVEPOINT strapi_migration_lock_settings',
      'SAVEPOINT strapi_migration_lock_settings',
      "SELECT set_config('transaction_timeout', '0', true) WHERE current_setting('transaction_timeout', true) IS NOT NULL",
      'RELEASE SAVEPOINT strapi_migration_lock_settings',
      'SAVEPOINT strapi_migration_lock_settings',
      'SET LOCAL tcp_keepalives_idle = 60',
      'ROLLBACK TO SAVEPOINT strapi_migration_lock_settings',
      'RELEASE SAVEPOINT strapi_migration_lock_settings',
      'SAVEPOINT strapi_migration_lock_settings',
      'SET LOCAL tcp_keepalives_interval = 10',
      'RELEASE SAVEPOINT strapi_migration_lock_settings',
      'SAVEPOINT strapi_migration_lock_settings',
      'SET LOCAL tcp_keepalives_count = 6',
      'RELEASE SAVEPOINT strapi_migration_lock_settings',
      'COMMIT',
    ]);
    expect(client.destroyRawConnection).toHaveBeenCalled();
  });

  it.each([
    ['null', null],
    ['a string', 't'],
    ['undefined', undefined],
  ])(
    'fails open instead of polling when pg_try_advisory_xact_lock returns %s',
    async (_label, acquired) => {
      const { db, calls, logger } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('pg_try_advisory_xact_lock')) {
            return { rows: [{ acquired }] };
          }
          return { rows: [] };
        },
      });
      const dialect = new PostgresDialect(db);
      const fn = jest.fn().mockResolvedValue('ran-unlocked');

      const result = await dialect.withMigrationLock('strapi_migrations', fn);

      expect(result).toBe('ran-unlocked');
      expect(fn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Unexpected result from pg_try_advisory_xact_lock')
      );
      expect(calls.filter((c) => c.sql.includes('pg_try_advisory_xact_lock'))).toHaveLength(1);
    }
  );

  it('reconnects with a new lock connection and keeps waiting when the connection drops mid-wait', async () => {
    let polls = 0;
    let rawConnections = 0;
    const { db, client, logger } = createMockDb({
      async acquireRawConnectionImpl() {
        rawConnections += 1;
        return { __knexUid: `raw-${rawConnections}` };
      },
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          polls += 1;
          if (polls === 1) {
            return { rows: [{ acquired: false }] };
          }
          if (polls === 2) {
            throw new Error('Client has encountered a connection error and is not queryable');
          }
          return { rows: [{ acquired: true }] };
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-locked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn, {
      pollIntervalMs: 1,
      reconnectDelayMs: 1,
      waitLogIntervalMs: 0,
    });

    expect(result).toBe('ran-locked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(2);
    expect(client.destroyRawConnection).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (1/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it('gives up reconnecting after the maximum and throws instead of running unlocked', async () => {
    let polls = 0;
    const { db, client, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          polls += 1;
          if (polls === 1) {
            return { rows: [{ acquired: false }] };
          }
          throw new Error('Client has encountered a connection error and is not queryable');
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-unlocked');

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, {
        pollIntervalMs: 1,
        reconnectDelayMs: 1,
        waitLogIntervalMs: 0,
      })
    ).rejects.toThrow('Lost the connection while waiting for migration lock "strapi_migrations"');

    expect(fn).not.toHaveBeenCalled();
    // One initial connection plus five reconnects.
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(6);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (5/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it('does not reconnect when the lock query fails before this instance has waited', async () => {
    const { db, client, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_xact_lock')) {
          throw new Error('permission denied for function pg_try_advisory_xact_lock');
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-unlocked');

    await dialect.withMigrationLock('strapi_migrations', fn, { pollIntervalMs: 1 });

    expect(client.acquireRawConnection).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('reconnecting'));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries and throws instead of failing open when acquiring the raw lock connection itself fails', async () => {
    const { db, client, logger } = createMockDb({
      async acquireRawConnectionImpl() {
        throw new Error('too many clients already');
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-unlocked');

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, { reconnectDelayMs: 1 })
    ).rejects.toThrow('too many clients already');

    expect(fn).not.toHaveBeenCalled();
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(6);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (5/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it('retries and succeeds when acquiring the raw lock connection fails transiently', async () => {
    let attempts = 0;
    const rawConn = { __knexUid: 'raw-recovered' };
    const { db, client, logger } = createMockDb({
      async acquireRawConnectionImpl() {
        attempts += 1;
        if (attempts < 3) {
          throw new Error('ECONNREFUSED');
        }
        return rawConn;
      },
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ok');

    const result = await dialect.withMigrationLock('strapi_migrations', fn, {
      reconnectDelayMs: 1,
    });

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (2/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it('commits to release the lock and closes connection when the callback throws', async () => {
    const { db, client, calls, rawConn } = createMockDb({
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);
    const [key1, key2] = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');
    const migrationError = new Error('migration failed');

    await expect(
      dialect.withMigrationLock('strapi_migrations', async () => {
        throw migrationError;
      })
    ).rejects.toBe(migrationError);

    expect(calls.map((c) => c.sql)).toEqual([
      'BEGIN ISOLATION LEVEL READ COMMITTED',
      `SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired, pg_is_in_recovery() AS standby`,
      ...expectedPostgresOptionalSettingsSql,
      'COMMIT',
    ]);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('skips the lock with a warning when the client cannot open out-of-pool connections', async () => {
    const { db, client, calls, logger } = createMockDb({
      hasRawConnectionMethods: false,
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn().mockResolvedValue('ok');

    await expect(dialect.withMigrationLock('strapi_migrations', fn)).resolves.toBe('ok');

    expect(fn).toHaveBeenCalledTimes(1);
    expect(client.acquireConnection).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('the database client cannot open out-of-pool connections')
    );
  });

  it('logs a failed release and still destroys the out-of-pool lock connection', async () => {
    // The lock never runs on the Knex pool, so a failed COMMIT only needs the raw
    // connection destroyed. The pool must not be touched.
    const unlockError = new Error('connection dropped');
    const { db, client, rawConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql === 'COMMIT') {
          throw unlockError;
        }
        return defaultPostgresOnRaw(sql);
      },
    });
    const dialect = new PostgresDialect(db);

    await expect(dialect.withMigrationLock('strapi_migrations', async () => 'ok')).resolves.toBe(
      'ok'
    );

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to release migration lock "strapi_migrations"')
    );
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    expect(client.releaseConnection).not.toHaveBeenCalled();
  });

  it.each([
    ['boolean true', true],
    ['string "t"', 't'],
  ])(
    'rolls back and fails open with a warning when PostgreSQL is in recovery (standby=%s)',
    async (_label, standby) => {
      const { db, client, calls, rawConn, logger } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('pg_try_advisory_xact_lock')) {
            return { rows: [{ acquired: true, standby }] };
          }
          return { rows: [] };
        },
      });
      const dialect = new PostgresDialect(db);
      const fn = jest.fn().mockResolvedValue('ran-unlocked');

      const result = await dialect.withMigrationLock('strapi_migrations', fn);

      expect(result).toBe('ran-unlocked');
      expect(fn).toHaveBeenCalledTimes(1);
      expect(calls[calls.length - 1]).toEqual({
        sql: 'ROLLBACK',
        bindings: [],
        conn: rawConn,
      });
      expect(calls.some((c) => c.sql === 'COMMIT')).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('in recovery (standby)'));
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('continuing without a distributed lock')
      );
      expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    }
  );
});

describe('MysqlDialect.withMigrationLock', () => {
  it('uses an out-of-pool raw connection, checks wsrep_cluster_size, sets session wait_timeout, polls GET_LOCK(?, 0), and releases the lock', async () => {
    const { db, client, calls, rawConn } = createMockDb({
      database: 'configured_db',
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'active_db' }], []];
        }
        if (sql.includes('wsrep_cluster_size')) {
          return [[], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1, read_only: 0 }], []];
        }
        if (sql.includes('RELEASE_LOCK')) {
          return [[{ released: 1 }], []];
        }
        return [[], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const expectedLockName = getMysqlLockName('active_db', 'strapi_migrations');

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'done');

    expect(result).toBe('done');
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(1);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    expect(client.acquireConnection).not.toHaveBeenCalled();
    expect(calls).toEqual([
      { sql: 'SELECT DATABASE() AS db', bindings: [], conn: rawConn },
      { sql: "SHOW STATUS LIKE 'wsrep_cluster_size'", bindings: [], conn: rawConn },
      {
        sql: "SHOW VARIABLES LIKE 'group_replication_single_primary_mode'",
        bindings: [],
        conn: rawConn,
      },
      { sql: 'SET SESSION wait_timeout = 90', bindings: [], conn: rawConn },
      {
        sql: 'SELECT GET_LOCK(?, 0) AS acquired, @@global.read_only AS read_only',
        bindings: [expectedLockName],
        conn: rawConn,
      },
      { sql: 'SELECT RELEASE_LOCK(?) AS released', bindings: [expectedLockName], conn: rawConn },
    ]);
  });

  it('ignores errors from SET SESSION wait_timeout and still acquires the lock', async () => {
    const { db } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('SET SESSION wait_timeout')) {
          throw new Error('Access denied for SET SESSION wait_timeout');
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1, read_only: 0 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ok');
    expect(result).toBe('ok');
  });

  it.each([
    ['number 1', 1],
    ['string "1"', '1'],
    ['string "ON"', 'ON'],
  ])(
    'releases the lock and fails open with a warning when MySQL @@global.read_only is %s',
    async (_label, readOnlyValue) => {
      const { db, client, calls, rawConn, logger } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'strapi_db' }], []];
          }
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: 1, read_only: readOnlyValue }], []];
          }
          if (sql.includes('RELEASE_LOCK')) {
            return [[{ released: 1 }], []];
          }
          return [[], []];
        },
      });
      const dialect = new MysqlDialect(db);
      const expectedLockName = getMysqlLockName('strapi_db', 'strapi_migrations');
      const fn = jest.fn().mockResolvedValue('ran-unlocked');

      const result = await dialect.withMigrationLock('strapi_migrations', fn);

      expect(result).toBe('ran-unlocked');
      expect(fn).toHaveBeenCalledTimes(1);
      expect(calls).toContainEqual({
        sql: 'SELECT RELEASE_LOCK(?) AS released',
        bindings: [expectedLockName],
        conn: rawConn,
      });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('MySQL server is read-only')
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('continuing without a distributed lock')
      );
      expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    }
  );

  it.each([
    ['number 0', 0],
    ['null', null],
  ])(
    'throws MigrationLockLostError when MySQL keepalive IS_USED_LOCK ownership check returns %s',
    async (_label, heldValue) => {
      const { db, calls, rawConn, logger } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'strapi_db' }], []];
          }
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: 1, read_only: 0 }], []];
          }
          if (sql.includes('IS_USED_LOCK')) {
            return [[{ held: heldValue }], []];
          }
          return [[{ released: 1 }], []];
        },
      });
      const dialect = new MysqlDialect(db);
      const expectedLockName = getMysqlLockName('strapi_db', 'strapi_migrations');

      await expect(
        dialect.withMigrationLock(
          'strapi_migrations',
          async () => {
            await sleep(25);
            return 'done';
          },
          { keepAliveIntervalMs: 5 }
        )
      ).rejects.toThrow(MigrationLockLostError);

      expect(calls).toContainEqual({
        sql: 'SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS held',
        bindings: [expectedLockName],
        conn: rawConn,
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('is no longer held by this connection')
      );
    }
  );

  it('keeps the lock healthy when MySQL keepalive IS_USED_LOCK ownership check returns 1', async () => {
    const { db, calls, logger, rawConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1, read_only: 0 }], []];
        }
        if (sql.includes('IS_USED_LOCK')) {
          return [[{ held: 1 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const expectedLockName = getMysqlLockName('strapi_db', 'strapi_migrations');

    const result = await dialect.withMigrationLock(
      'strapi_migrations',
      async () => {
        await sleep(25);
        return 'done';
      },
      { keepAliveIntervalMs: 5 }
    );

    expect(result).toBe('done');
    expect(calls).toContainEqual({
      sql: 'SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS held',
      bindings: [expectedLockName],
      conn: rawConn,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('ignores errors from SHOW STATUS wsrep_cluster_size and still acquires the lock', async () => {
    const { db } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('wsrep_cluster_size')) {
          throw new Error('Access denied for SHOW STATUS');
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ok');
    expect(result).toBe('ok');
  });

  it('fails open with a warning instead of taking a node-local GET_LOCK on a multi-node Galera/PXC cluster', async () => {
    const { db, client, calls, rawConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('wsrep_cluster_size')) {
          return [[{ Variable_name: 'wsrep_cluster_size', Value: '3' }], []];
        }
        return [[], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-unlocked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn);

    expect(result).toBe('ran-unlocked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.sql.includes('GET_LOCK'))).toBe(false);
    expect(calls.some((c) => c.sql.includes('RELEASE_LOCK'))).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('wsrep_cluster_size=3'));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('acquires GET_LOCK normally when wsrep_cluster_size is 1', async () => {
    const { db, calls } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('wsrep_cluster_size')) {
          return [[{ Variable_name: 'wsrep_cluster_size', Value: '1' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);

    await expect(dialect.withMigrationLock('strapi_migrations', async () => 'ok')).resolves.toBe(
      'ok'
    );
    expect(calls.some((c) => c.sql.includes('GET_LOCK'))).toBe(true);
  });

  it('warns and fails open on multi-primary Group Replication clusters without calling GET_LOCK', async () => {
    const { db, client, calls, logger, rawConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('group_replication_single_primary_mode')) {
          return [[{ Variable_name: 'group_replication_single_primary_mode', Value: 'OFF' }], []];
        }
        if (sql.includes('replication_group_members')) {
          return [[{ online_members: 3 }], []];
        }
        return [[], []];
      },
    });
    const dialect = new MysqlDialect(db);

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ran');

    expect(result).toBe('ran');
    expect(calls.some((c) => c.sql.includes('GET_LOCK'))).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('online_members=3'));
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('treats unreadable performance_schema on multi-primary Group Replication as unsupported', async () => {
    const createGrDb = () =>
      createMockDb({
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'strapi_db' }], []];
          }
          if (sql.includes('group_replication_single_primary_mode')) {
            return [[{ Variable_name: 'group_replication_single_primary_mode', Value: 'OFF' }], []];
          }
          if (sql.includes('replication_group_members')) {
            throw Object.assign(new Error('SELECT command denied to user'), {
              code: 'ER_TABLEACCESS_DENIED_ERROR',
            });
          }
          return [[], []];
        },
      });

    // With allowUnlocked: false, fails the boot with MigrationLockUnsupportedError.
    const strict = createGrDb();
    const strictDialect = new MysqlDialect(strict.db);
    await expect(
      strictDialect.withMigrationLock('strapi_migrations', async () => 'ran', {
        allowUnlocked: false,
      })
    ).rejects.toBeInstanceOf(MigrationLockUnsupportedError);
    expect(strict.calls.some((c) => c.sql.includes('GET_LOCK'))).toBe(false);

    // With default allowUnlocked, warns and fails open without calling GET_LOCK.
    const open = createGrDb();
    const openDialect = new MysqlDialect(open.db);
    const result = await openDialect.withMigrationLock('strapi_migrations', async () => 'ran');
    expect(result).toBe('ran');
    expect(open.calls.some((c) => c.sql.includes('GET_LOCK'))).toBe(false);
    expect(open.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('performance_schema.replication_group_members')
    );
  });

  it('treats unparseable online_members on multi-primary Group Replication as unsupported', async () => {
    const { db, calls } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('group_replication_single_primary_mode')) {
          return [[{ Variable_name: 'group_replication_single_primary_mode', Value: 'OFF' }], []];
        }
        if (sql.includes('replication_group_members')) {
          return [[{ online_members: null }], []];
        }
        return [[], []];
      },
    });
    const dialect = new MysqlDialect(db);

    await expect(
      dialect.withMigrationLock('strapi_migrations', async () => 'ran', {
        allowUnlocked: false,
      })
    ).rejects.toBeInstanceOf(MigrationLockUnsupportedError);
    expect(calls.some((c) => c.sql.includes('GET_LOCK'))).toBe(false);
  });

  it('acquires GET_LOCK normally on single-primary Group Replication clusters', async () => {
    const { db, calls } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('group_replication_single_primary_mode')) {
          return [[{ Variable_name: 'group_replication_single_primary_mode', Value: 'ON' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1, read_only: 0 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);

    await expect(dialect.withMigrationLock('strapi_migrations', async () => 'ok')).resolves.toBe(
      'ok'
    );
    expect(calls.some((c) => c.sql.includes('GET_LOCK'))).toBe(true);
    expect(calls.some((c) => c.sql.includes('replication_group_members'))).toBe(false);
  });

  it('polls GET_LOCK(?, 0) until acquired and logs periodically while waiting', async () => {
    let attempts = 0;
    const { db, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          attempts += 1;
          return [[{ acquired: attempts >= 3 ? 1 : 0 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'acquired', {
      pollIntervalMs: 5,
      waitLogIntervalMs: 1,
    });

    expect(result).toBe('acquired');
    expect(attempts).toBe(3);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Waiting for MySQL migration lock "strapi_migrations"')
    );
  });

  it('reconnects with a new lock connection and keeps waiting when the connection drops mid-wait', async () => {
    let attempts = 0;
    let rawConnections = 0;
    const { db, client, logger } = createMockDb({
      async acquireRawConnectionImpl() {
        rawConnections += 1;
        return { __knexUid: `raw-${rawConnections}` };
      },
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          attempts += 1;
          if (attempts === 1) {
            return [[{ acquired: 0 }], []];
          }
          if (attempts === 2) {
            throw new Error('Connection lost: The server closed the connection.');
          }
          return [[{ acquired: 1 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-locked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn, {
      pollIntervalMs: 1,
      reconnectDelayMs: 1,
      waitLogIntervalMs: 0,
    });

    expect(result).toBe('ran-locked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reconnecting (1/5)'));
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it('fails open without reconnecting when GET_LOCK errors before this instance has waited', async () => {
    const { db, client, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          throw new Error('pxc_strict_mode prevents GET_LOCK');
        }
        return [[], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-unlocked');

    await dialect.withMigrationLock('strapi_migrations', fn, { pollIntervalMs: 1 });

    expect(client.acquireRawConnection).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('reconnecting'));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries and then throws when the lock connection cannot be opened', async () => {
    const { db, client, logger } = createMockDb({
      async acquireRawConnectionImpl() {
        throw new Error('connect ECONNREFUSED 10.0.0.5:3306');
      },
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-unlocked');

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, {
        pollIntervalMs: 1,
        reconnectDelayMs: 1,
      })
    ).rejects.toThrow('ECONNREFUSED');

    expect(fn).not.toHaveBeenCalled();
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(6);
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
  });

  it('clamps keepAliveIntervalMs to [1, 30000] so keepalive pings cannot be disabled or exceed wait_timeout', async () => {
    const { db, calls } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1, read_only: 0 }], []];
        }
        if (sql.includes('IS_USED_LOCK')) {
          return [[{ held: 1 }], []];
        }
        if (sql.includes('RELEASE_LOCK')) {
          return [[{ released: 1 }], []];
        }
        return [[], []];
      },
    });
    const dialect = new MysqlDialect(db);

    await dialect.withMigrationLock(
      'strapi_migrations',
      async () => {
        await sleep(25);
        return 'ok';
      },
      { keepAliveIntervalMs: 0 }
    );

    const keepAliveCalls = calls.filter((c) => c.sql.includes('IS_USED_LOCK'));
    expect(keepAliveCalls.length).toBeGreaterThanOrEqual(1);

    // Upper bound clamp: keepAliveIntervalMs > 30000 is clamped to 30000.
    expect(
      normalizeMigrationLockOptions({ keepAliveIntervalMs: 120_000 }, 30_000, {
        minKeepAliveIntervalMs: 1,
        maxKeepAliveIntervalMs: 30_000,
      }).keepAliveIntervalMs
    ).toBe(30_000);
  });

  it.each([
    ['boolean false', false],
    ['number 0', 0],
    ['string "0"', '0'],
    ['bigint 0n', BigInt(0)],
  ])(
    'throws MigrationLockTimeoutError when GET_LOCK returns %s and explicit timeoutMs is exceeded',
    async (_label, returnValue) => {
      const { db, client, calls, rawConn } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'strapi_db' }], []];
          }
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: returnValue }], []];
          }
          return [[], []];
        },
      });
      const dialect = new MysqlDialect(db);
      const fn = jest.fn();

      await expect(
        dialect.withMigrationLock('strapi_migrations', fn, {
          timeoutMs: 0,
        })
      ).rejects.toThrow(MigrationLockTimeoutError);

      expect(fn).not.toHaveBeenCalled();
      expect(calls.some((c) => c.sql.includes('RELEASE_LOCK'))).toBe(false);
      expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    }
  );

  it.each([
    [
      'pxc_strict_mode in message',
      new Error(
        'Percona-XtraDB-Cluster prohibits use of GET_LOCK with pxc_strict_mode = ENFORCING'
      ),
      'pxc_strict_mode',
    ],
    [
      'pxc_strict_mode in sqlMessage',
      Object.assign(new Error('ER_UNKNOWN_ERROR'), {
        errno: 1105,
        sqlMessage:
          'Percona-XtraDB-Cluster prohibits use of GET_LOCK with pxc_strict_mode = ENFORCING',
      }),
      'pxc_strict_mode',
    ],
    [
      'MariaDB Galera errno 1235',
      Object.assign(
        new Error(
          "This version of MariaDB doesn't yet support 'GET_LOCK in cluster (WSREP_ON=ON)'"
        ),
        { errno: 1235 }
      ),
      'WSREP_ON=ON',
    ],
  ])(
    'fails open with a warning and runs callback unlocked when GET_LOCK fails with %s',
    async (_label, clusterError, expectedSubstring) => {
      const { db, client, calls, rawConn, logger } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'strapi_db' }], []];
          }
          if (sql.includes('GET_LOCK')) {
            throw clusterError;
          }
          return [[], []];
        },
      });
      const dialect = new MysqlDialect(db);
      const fn = jest.fn().mockResolvedValue('ran-unlocked');

      const result = await dialect.withMigrationLock('strapi_migrations', fn);

      expect(result).toBe('ran-unlocked');
      expect(fn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(expectedSubstring));
      expect(calls.some((c) => c.sql.includes('RELEASE_LOCK'))).toBe(false);
      expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    }
  );

  it('fails open with a warning and runs callback unlocked when GET_LOCK returns NULL', async () => {
    const { db, client, calls, rawConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: null }], []];
        }
        return [[], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn().mockResolvedValue('ran-unlocked');

    const result = await dialect.withMigrationLock('strapi_migrations', fn);

    expect(result).toBe('ran-unlocked');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('continuing without a distributed lock')
    );
    expect(calls.some((c) => c.sql.includes('RELEASE_LOCK'))).toBe(false);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it('releases the lock and preserves the original error when callback and RELEASE_LOCK both fail', async () => {
    const { db, client, rawConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1 }], []];
        }
        if (sql.includes('RELEASE_LOCK')) {
          throw new Error('unlock failed');
        }
        return [[], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const originalError = new Error('migration error');

    await expect(
      dialect.withMigrationLock('strapi_migrations', async () => {
        throw originalError;
      })
    ).rejects.toBe(originalError);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to release migration lock "strapi_migrations"')
    );
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
  });

  it.each([[0], [null]])(
    'logs a warning and closes connection without failing a succeeding callback when RELEASE_LOCK returns %p',
    async (releasedValue) => {
      const { db, client, rawConn, logger } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'strapi_db' }], []];
          }
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: 1 }], []];
          }
          if (sql.includes('RELEASE_LOCK')) {
            return [[{ released: releasedValue }], []];
          }
          return [[], []];
        },
      });
      const dialect = new MysqlDialect(db);

      await expect(dialect.withMigrationLock('strapi_migrations', async () => 'ok')).resolves.toBe(
        'ok'
      );

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('was not held by this session during release')
      );
      expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    }
  );
});

describe('SqliteDialect.withMigrationLock', () => {
  it('runs the callback directly without acquiring a lock connection', async () => {
    const { db, client, calls } = createMockDb();
    const dialect = new SqliteDialect(db);

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ok');

    expect(result).toBe('ok');
    expect(client.acquireRawConnection).not.toHaveBeenCalled();
    expect(client.acquireConnection).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('propagates errors from the callback directly', async () => {
    const { db } = createMockDb();
    const dialect = new SqliteDialect(db);
    const err = new Error('sqlite migration failed');

    await expect(
      dialect.withMigrationLock('strapi_migrations', async () => {
        throw err;
      })
    ).rejects.toBe(err);
  });

  it('throws MigrationLockUnsupportedError when allowUnlocked is false', async () => {
    const { db } = createMockDb();
    const dialect = new SqliteDialect(db);
    const fn = jest.fn();

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, { allowUnlocked: false })
    ).rejects.toThrow(MigrationLockUnsupportedError);

    expect(fn).not.toHaveBeenCalled();
  });
});

describe('Database settings.migrationLock validation', () => {
  const createDbWithMigrationLock = (migrationLock: unknown) =>
    new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      },
      settings: {
        migrations: { dir: '/tmp' },
        migrationLock: migrationLock as any,
      },
    });

  it('accepts undefined, booleans, and valid configuration objects', async () => {
    for (const valid of [
      undefined,
      false,
      true,
      {},
      { enabled: false },
      { enabled: true, allowUnlocked: false, timeoutMs: 0 },
      { timeoutMs: 30_000 },
    ]) {
      const db = createDbWithMigrationLock(valid);
      await db.destroy();
    }
  });

  it('rejects invalid top-level migrationLock values with quoted strings', () => {
    expect(() => createDbWithMigrationLock('true')).toThrow(
      'Invalid database setting "migrationLock": expected a boolean or configuration object, received "true"'
    );
    expect(() => createDbWithMigrationLock(null)).toThrow(
      'Invalid database setting "migrationLock"'
    );
    expect(() => createDbWithMigrationLock([])).toThrow('Invalid database setting "migrationLock"');
  });

  it('rejects invalid nested migrationLock fields with quoted strings', () => {
    expect(() => createDbWithMigrationLock({ enabled: 'true' })).toThrow(
      'Invalid database setting "migrationLock.enabled": expected a boolean, received "true"'
    );
    expect(() => createDbWithMigrationLock({ allowUnlocked: 'false' })).toThrow(
      'Invalid database setting "migrationLock.allowUnlocked": expected a boolean, received "false"'
    );
    expect(() => createDbWithMigrationLock({ timeoutMs: '30000' })).toThrow(
      'Invalid database setting "migrationLock.timeoutMs": expected a non-negative number of milliseconds, received "30000"'
    );
    expect(() => createDbWithMigrationLock({ timeoutMs: -1 })).toThrow(
      'Invalid database setting "migrationLock.timeoutMs"'
    );
    expect(() => createDbWithMigrationLock({ timeoutMs: Number.NaN })).toThrow(
      'Invalid database setting "migrationLock.timeoutMs"'
    );
  });
});
