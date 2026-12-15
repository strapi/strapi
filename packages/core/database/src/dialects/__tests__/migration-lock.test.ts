import PostgresDialect from '../postgresql';
import MysqlDialect from '../mysql';
import SqliteDialect from '../sqlite';
import {
  DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS,
  getMysqlLockName,
  getPostgresAdvisoryLockKeys,
  parseMysqlLockResult,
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
  onRaw?: (sql: string, bindings: unknown[], conn: unknown) => Promise<unknown> | unknown;
}) => {
  const calls: RawCall[] = [];
  const pooledConn = { __knexUid: 'pooled-1' };
  const rawConn = { __knexUid: 'raw-1' };
  const hasDatabaseOption = options !== undefined && 'database' in options;

  const client = {
    connectionSettings: {
      database: hasDatabaseOption ? options.database : 'strapi_db',
      schema: options?.schema,
    },
    pool: options?.poolMax !== undefined ? { max: options.poolMax } : { max: 10 },
    acquireConnection: jest.fn().mockResolvedValue(pooledConn),
    releaseConnection: jest.fn().mockResolvedValue(undefined),
    acquireRawConnection: jest.fn().mockResolvedValue(rawConn),
    destroyRawConnection: jest.fn().mockResolvedValue(undefined),
  };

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
  if (sql.includes('current_setting')) {
    return { rows: [{ lock_timeout: '0' }] };
  }
  if (sql.includes('pg_advisory_unlock')) {
    return { rows: [{ unlocked: true }] };
  }
  return { rows: [] };
};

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
});

describe('PostgresDialect.withMigrationLock', () => {
  it('acquires and releases pg_advisory_lock on the same pinned connection', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      schema: 'app_schema',
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);
    const expectedKeys = getPostgresAdvisoryLockKeys('strapi:app_schema:strapi_migrations');

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ok');

    expect(result).toBe('ok');
    expect(client.acquireConnection).toHaveBeenCalledTimes(1);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
    expect(calls).toEqual([
      {
        sql: "SELECT current_setting('lock_timeout', true) AS lock_timeout",
        bindings: [],
        conn: pooledConn,
      },
      {
        sql: "SELECT set_config('lock_timeout', ?, false)",
        bindings: [`${DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS * 1000}ms`],
        conn: pooledConn,
      },
      { sql: 'SELECT pg_advisory_lock(?, ?)', bindings: expectedKeys, conn: pooledConn },
      {
        sql: "SELECT set_config('lock_timeout', ?, false)",
        bindings: ['0'],
        conn: pooledConn,
      },
      {
        sql: 'SELECT pg_advisory_unlock(?, ?) AS unlocked',
        bindings: expectedKeys,
        conn: pooledConn,
      },
    ]);
  });

  it('sets lock_timeout via set_config before pg_advisory_lock and restores previous value after', async () => {
    const { db, calls, pooledConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('current_setting')) {
          return { rows: [{ lock_timeout: '5s' }] };
        }
        if (sql.includes('pg_advisory_unlock')) {
          return { rows: [{ unlocked: true }] };
        }
        return { rows: [] };
      },
    });
    const dialect = new PostgresDialect(db);
    const expectedKeys = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');

    await dialect.withMigrationLock('strapi_migrations', async () => 'ok', { timeoutSeconds: 30 });

    expect(calls).toEqual([
      {
        sql: "SELECT current_setting('lock_timeout', true) AS lock_timeout",
        bindings: [],
        conn: pooledConn,
      },
      {
        sql: "SELECT set_config('lock_timeout', ?, false)",
        bindings: ['30000ms'],
        conn: pooledConn,
      },
      { sql: 'SELECT pg_advisory_lock(?, ?)', bindings: expectedKeys, conn: pooledConn },
      {
        sql: "SELECT set_config('lock_timeout', ?, false)",
        bindings: ['5s'],
        conn: pooledConn,
      },
      {
        sql: 'SELECT pg_advisory_unlock(?, ?) AS unlocked',
        bindings: expectedKeys,
        conn: pooledConn,
      },
    ]);
  });

  it('uses pg_try_advisory_lock without setting lock_timeout when timeoutSeconds is 0 and lock is acquired', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_lock')) {
          return { rows: [{ acquired: true }] };
        }
        return defaultPostgresOnRaw(sql);
      },
    });
    const dialect = new PostgresDialect(db);
    const expectedKeys = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ok', {
      timeoutSeconds: 0,
    });

    expect(result).toBe('ok');
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
    expect(calls).toEqual([
      {
        sql: 'SELECT pg_try_advisory_lock(?, ?) AS acquired',
        bindings: expectedKeys,
        conn: pooledConn,
      },
      {
        sql: 'SELECT pg_advisory_unlock(?, ?) AS unlocked',
        bindings: expectedKeys,
        conn: pooledConn,
      },
    ]);
  });

  it('throws a timeout error without calling callback or unlock when timeoutSeconds is 0 and pg_try_advisory_lock returns false', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_try_advisory_lock')) {
          return { rows: [{ acquired: false }] };
        }
        return defaultPostgresOnRaw(sql);
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn();

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, { timeoutSeconds: 0 })
    ).rejects.toThrow(
      'Timed out after 0s waiting for PostgreSQL migration lock "strapi_migrations"'
    );

    expect(fn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.sql)).toEqual(['SELECT pg_try_advisory_lock(?, ?) AS acquired']);
    expect((pooledConn as any).__knex__disposed).toBeInstanceOf(Error);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(pooledConn);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('clamps positive sub-millisecond timeoutSeconds to 1ms instead of 0ms', async () => {
    const { db, calls, pooledConn } = createMockDb({
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);
    const expectedKeys = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations');

    await dialect.withMigrationLock('strapi_migrations', async () => 'ok', {
      timeoutSeconds: 0.0005,
    });

    expect(calls).toEqual([
      {
        sql: "SELECT current_setting('lock_timeout', true) AS lock_timeout",
        bindings: [],
        conn: pooledConn,
      },
      {
        sql: "SELECT set_config('lock_timeout', ?, false)",
        bindings: ['1ms'],
        conn: pooledConn,
      },
      { sql: 'SELECT pg_advisory_lock(?, ?)', bindings: expectedKeys, conn: pooledConn },
      {
        sql: "SELECT set_config('lock_timeout', ?, false)",
        bindings: ['0'],
        conn: pooledConn,
      },
      {
        sql: 'SELECT pg_advisory_unlock(?, ?) AS unlocked',
        bindings: expectedKeys,
        conn: pooledConn,
      },
    ]);
  });

  it('releases the lock and connection when the callback throws', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      onRaw: defaultPostgresOnRaw,
    });
    const dialect = new PostgresDialect(db);
    const migrationError = new Error('migration failed');

    await expect(
      dialect.withMigrationLock('strapi_migrations', async () => {
        throw migrationError;
      })
    ).rejects.toBe(migrationError);

    expect(calls.map((c) => c.sql)).toEqual([
      "SELECT current_setting('lock_timeout', true) AS lock_timeout",
      "SELECT set_config('lock_timeout', ?, false)",
      'SELECT pg_advisory_lock(?, ?)',
      "SELECT set_config('lock_timeout', ?, false)",
      'SELECT pg_advisory_unlock(?, ?) AS unlocked',
    ]);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('does not mask the callback error if pg_advisory_unlock fails and marks the connection disposed', async () => {
    const unlockError = new Error('connection dropped');
    const { db, client, pooledConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_advisory_unlock')) {
          throw unlockError;
        }
        return defaultPostgresOnRaw(sql);
      },
    });
    const dialect = new PostgresDialect(db);
    const migrationError = new Error('original migration error');

    await expect(
      dialect.withMigrationLock('strapi_migrations', async () => {
        throw migrationError;
      })
    ).rejects.toBe(migrationError);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to release migration lock "strapi_migrations"')
    );
    expect((pooledConn as any).__knex__disposed).toBe(unlockError);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(pooledConn);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('resolves with callback return value, logs a warning, and disposes the connection when unlock throws after a succeeding callback', async () => {
    const unlockError = new Error('socket closed during unlock');
    const { db, client, pooledConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_advisory_unlock')) {
          throw unlockError;
        }
        return defaultPostgresOnRaw(sql);
      },
    });
    const dialect = new PostgresDialect(db);

    await expect(
      dialect.withMigrationLock('strapi_migrations', async () => 'migrated-ok')
    ).resolves.toBe('migrated-ok');

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to release migration lock "strapi_migrations"')
    );
    expect((pooledConn as any).__knex__disposed).toBe(unlockError);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(pooledConn);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('logs a warning and disposes the connection without failing a succeeding callback when pg_advisory_unlock returns false', async () => {
    const { db, client, pooledConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_advisory_unlock')) {
          return { rows: [{ unlocked: false }] };
        }
        return defaultPostgresOnRaw(sql);
      },
    });
    const dialect = new PostgresDialect(db);

    await expect(dialect.withMigrationLock('strapi_migrations', async () => 'ok')).resolves.toBe(
      'ok'
    );

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('was not held by this session during release')
    );
    expect((pooledConn as any).__knex__disposed).toBeInstanceOf(Error);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(pooledConn);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('disposes and releases the connection without calling unlock when pg_advisory_lock fails', async () => {
    const lockError = new Error('lock timeout');
    const { db, client, calls, pooledConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('pg_advisory_lock')) {
          throw lockError;
        }
        return defaultPostgresOnRaw(sql);
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn();

    await expect(dialect.withMigrationLock('strapi_migrations', fn)).rejects.toBe(lockError);

    expect(fn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.sql)).toEqual([
      "SELECT current_setting('lock_timeout', true) AS lock_timeout",
      "SELECT set_config('lock_timeout', ?, false)",
      'SELECT pg_advisory_lock(?, ?)',
      "SELECT set_config('lock_timeout', ?, false)",
    ]);
    expect((pooledConn as any).__knex__disposed).toBe(lockError);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(pooledConn);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it.each([[1], [2]])(
    'uses an out-of-pool raw connection when pool.max === %i (<= 2) to avoid deadlocking the pool',
    async (poolMax) => {
      const { db, client, calls, rawConn } = createMockDb({
        poolMax,
        onRaw: defaultPostgresOnRaw,
      });
      const dialect = new PostgresDialect(db);

      await dialect.withMigrationLock('strapi_migrations', async () => 'done');

      expect(client.acquireConnection).not.toHaveBeenCalled();
      expect(client.releaseConnection).not.toHaveBeenCalled();
      expect(client.acquireRawConnection).toHaveBeenCalledTimes(1);
      expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
      expect(calls.every((c) => c.conn === rawConn)).toBe(true);
    }
  );

  it('destroys the raw connection without calling release when acquire fails on the pool.max <= 2 path', async () => {
    const acquireError = new Error('raw acquire failed');
    const { db, client, calls, rawConn } = createMockDb({
      poolMax: 2,
      async onRaw(sql) {
        if (sql.includes('pg_advisory_lock')) {
          throw acquireError;
        }
        return defaultPostgresOnRaw(sql);
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn();

    await expect(dialect.withMigrationLock('strapi_migrations', fn)).rejects.toBe(acquireError);

    expect(fn).not.toHaveBeenCalled();
    expect(calls.some((c) => c.sql.includes('pg_advisory_unlock'))).toBe(false);
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(1);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    expect(client.releaseConnection).not.toHaveBeenCalled();
  });
});

describe('MysqlDialect.withMigrationLock', () => {
  it('acquires and releases GET_LOCK / RELEASE_LOCK on the same pinned connection', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      database: 'prod_db',
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'prod_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const expectedLockName = getMysqlLockName('prod_db', 'strapi_migrations');

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 42);

    expect(result).toBe(42);
    expect(client.acquireConnection).toHaveBeenCalledTimes(1);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
    expect(calls).toEqual([
      {
        sql: 'SELECT DATABASE() AS db',
        bindings: [],
        conn: pooledConn,
      },
      {
        sql: 'SELECT GET_LOCK(?, ?) AS acquired',
        bindings: [expectedLockName, DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS],
        conn: pooledConn,
      },
      {
        sql: 'SELECT RELEASE_LOCK(?) AS released',
        bindings: [expectedLockName],
        conn: pooledConn,
      },
    ]);
  });

  it.each([[undefined], ['']])(
    'scopes MySQL lock name via SELECT DATABASE() when connectionSettings.database is %p',
    async (configuredDatabase) => {
      const { db, calls, pooledConn } = createMockDb({
        database: configuredDatabase,
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'runtime_db' }], []];
          }
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: 1 }], []];
          }
          return [[{ released: 1 }], []];
        },
      });
      const dialect = new MysqlDialect(db);
      const expectedLockName = getMysqlLockName('runtime_db', 'strapi_migrations');

      await dialect.withMigrationLock('strapi_migrations', async () => 'ok');

      expect(calls).toEqual([
        {
          sql: 'SELECT DATABASE() AS db',
          bindings: [],
          conn: pooledConn,
        },
        {
          sql: 'SELECT GET_LOCK(?, ?) AS acquired',
          bindings: [expectedLockName, DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS],
          conn: pooledConn,
        },
        {
          sql: 'SELECT RELEASE_LOCK(?) AS released',
          bindings: [expectedLockName],
          conn: pooledConn,
        },
      ]);
    }
  );

  it.each([[null], ['']])(
    'falls back to connectionSettings.database when SELECT DATABASE() returns %p',
    async (runtimeDatabase) => {
      const { db, calls, pooledConn } = createMockDb({
        database: 'configured_db',
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: runtimeDatabase }], []];
          }
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: 1 }], []];
          }
          return [[{ released: 1 }], []];
        },
      });
      const dialect = new MysqlDialect(db);
      const expectedLockName = getMysqlLockName('configured_db', 'strapi_migrations');

      await dialect.withMigrationLock('strapi_migrations', async () => 'ok');

      expect(calls).toEqual([
        {
          sql: 'SELECT DATABASE() AS db',
          bindings: [],
          conn: pooledConn,
        },
        {
          sql: 'SELECT GET_LOCK(?, ?) AS acquired',
          bindings: [expectedLockName, DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS],
          conn: pooledConn,
        },
        {
          sql: 'SELECT RELEASE_LOCK(?) AS released',
          bindings: [expectedLockName],
          conn: pooledConn,
        },
      ]);
    }
  );

  it.each([['1'], [true], [BigInt(1)]])(
    'accepts truthy driver representation %p from GET_LOCK',
    async (acquiredValue) => {
      const { db, client, pooledConn } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'strapi_db' }], []];
          }
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: acquiredValue }], []];
          }
          return [[{ released: 1 }], []];
        },
      });
      const dialect = new MysqlDialect(db);

      await expect(
        dialect.withMigrationLock('strapi_migrations', async () => 'acquired')
      ).resolves.toBe('acquired');

      expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
    }
  );

  it('throws a timeout error and releases connection without RELEASE_LOCK when GET_LOCK returns 0', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        return [[{ acquired: 0 }], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn();

    await expect(
      dialect.withMigrationLock('strapi_migrations', fn, { timeoutSeconds: 15 })
    ).rejects.toThrow(
      'Timed out after 15s waiting to acquire MySQL migration lock "strapi_migrations".'
    );

    expect(fn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.sql)).toEqual([
      'SELECT DATABASE() AS db',
      'SELECT GET_LOCK(?, ?) AS acquired',
    ]);
    expect((pooledConn as any).__knex__disposed).toBeInstanceOf(Error);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(pooledConn);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('throws a failure error and releases connection without RELEASE_LOCK when GET_LOCK returns NULL', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        return [[{ acquired: null }], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn();

    await expect(dialect.withMigrationLock('strapi_migrations', fn)).rejects.toThrow(
      'Failed to acquire MySQL migration lock "strapi_migrations" (GET_LOCK returned null).'
    );

    expect(fn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.sql)).toEqual([
      'SELECT DATABASE() AS db',
      'SELECT GET_LOCK(?, ?) AS acquired',
    ]);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('releases the lock and preserves the original error when callback and RELEASE_LOCK both fail', async () => {
    const { db, client, pooledConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ db: 'strapi_db' }], []];
        }
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1 }], []];
        }
        throw new Error('unlock failed');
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
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it.each([[0], [null]])(
    'logs a warning and disposes the connection without failing a succeeding callback when RELEASE_LOCK returns %p',
    async (releasedValue) => {
      const { db, client, pooledConn, logger } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('SELECT DATABASE()')) {
            return [[{ db: 'strapi_db' }], []];
          }
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: 1 }], []];
          }
          return [[{ released: releasedValue }], []];
        },
      });
      const dialect = new MysqlDialect(db);

      await expect(dialect.withMigrationLock('strapi_migrations', async () => 'ok')).resolves.toBe(
        'ok'
      );

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('was not held by this session during release')
      );
      expect((pooledConn as any).__knex__disposed).toBeInstanceOf(Error);
      expect(client.destroyRawConnection).toHaveBeenCalledWith(pooledConn);
      expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
    }
  );
});

describe('SqliteDialect.withMigrationLock', () => {
  it('runs the callback directly without acquiring a lock connection', async () => {
    const { db, client, calls } = createMockDb();
    const dialect = new SqliteDialect(db);

    const result = await dialect.withMigrationLock('strapi_migrations', async () => 'ok');

    expect(result).toBe('ok');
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
});
