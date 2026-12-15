import PostgresDialect from '../postgresql';
import MysqlDialect from '../mysql';
import SqliteDialect from '../sqlite';
import {
  DEFAULT_MYSQL_LOCK_TIMEOUT_SECONDS,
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

  const client = {
    connectionSettings: {
      database: options?.database ?? 'strapi_db',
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

describe('migration lock helpers', () => {
  it('derives deterministic signed 32-bit integer pairs for PostgreSQL keys', () => {
    const a = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations_internal');
    const b = getPostgresAdvisoryLockKeys('strapi:public:strapi_migrations_internal');
    const c = getPostgresAdvisoryLockKeys('strapi:custom:strapi_migrations_internal');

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
    const { db, client, calls, pooledConn } = createMockDb({ schema: 'app_schema' });
    const dialect = new PostgresDialect(db);
    const expectedKeys = getPostgresAdvisoryLockKeys(
      'strapi:app_schema:strapi_migrations_internal'
    );

    const result = await dialect.withMigrationLock('strapi_migrations_internal', async () => 'ok');

    expect(result).toBe('ok');
    expect(client.acquireConnection).toHaveBeenCalledTimes(1);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
    expect(calls).toEqual([
      { sql: 'SELECT pg_advisory_lock(?, ?)', bindings: expectedKeys, conn: pooledConn },
      { sql: 'SELECT pg_advisory_unlock(?, ?)', bindings: expectedKeys, conn: pooledConn },
    ]);
  });

  it('releases the lock and connection when the callback throws', async () => {
    const { db, client, calls, pooledConn } = createMockDb();
    const dialect = new PostgresDialect(db);
    const migrationError = new Error('migration failed');

    await expect(
      dialect.withMigrationLock('strapi_migrations_internal', async () => {
        throw migrationError;
      })
    ).rejects.toBe(migrationError);

    expect(calls.map((c) => c.sql)).toEqual([
      'SELECT pg_advisory_lock(?, ?)',
      'SELECT pg_advisory_unlock(?, ?)',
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
      },
    });
    const dialect = new PostgresDialect(db);
    const migrationError = new Error('original migration error');

    await expect(
      dialect.withMigrationLock('strapi_migrations_internal', async () => {
        throw migrationError;
      })
    ).rejects.toBe(migrationError);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to release migration lock "strapi_migrations_internal"')
    );
    expect((pooledConn as any).__knex__disposed).toBe(unlockError);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(pooledConn);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('releases the connection without calling unlock when pg_advisory_lock fails', async () => {
    const lockError = new Error('lock timeout');
    const { db, client, calls, pooledConn } = createMockDb({
      async onRaw() {
        throw lockError;
      },
    });
    const dialect = new PostgresDialect(db);
    const fn = jest.fn();

    await expect(dialect.withMigrationLock('strapi_migrations_internal', fn)).rejects.toBe(
      lockError
    );

    expect(fn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.sql)).toEqual(['SELECT pg_advisory_lock(?, ?)']);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('uses an out-of-pool raw connection when pool.max <= 1 to avoid deadlocking the pool', async () => {
    const { db, client, calls, rawConn } = createMockDb({ poolMax: 1 });
    const dialect = new PostgresDialect(db);

    await dialect.withMigrationLock('strapi_migrations_internal', async () => 'done');

    expect(client.acquireConnection).not.toHaveBeenCalled();
    expect(client.releaseConnection).not.toHaveBeenCalled();
    expect(client.acquireRawConnection).toHaveBeenCalledTimes(1);
    expect(client.destroyRawConnection).toHaveBeenCalledWith(rawConn);
    expect(calls.every((c) => c.conn === rawConn)).toBe(true);
  });
});

describe('MysqlDialect.withMigrationLock', () => {
  it('acquires and releases GET_LOCK / RELEASE_LOCK on the same pinned connection', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      database: 'prod_db',
      async onRaw(sql) {
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1 }], []];
        }
        return [[{ released: 1 }], []];
      },
    });
    const dialect = new MysqlDialect(db);
    const expectedLockName = getMysqlLockName('prod_db', 'strapi_migrations_internal');

    const result = await dialect.withMigrationLock('strapi_migrations_internal', async () => 42);

    expect(result).toBe(42);
    expect(client.acquireConnection).toHaveBeenCalledTimes(1);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
    expect(calls).toEqual([
      {
        sql: 'SELECT GET_LOCK(?, ?) AS acquired',
        bindings: [expectedLockName, DEFAULT_MYSQL_LOCK_TIMEOUT_SECONDS],
        conn: pooledConn,
      },
      {
        sql: 'SELECT RELEASE_LOCK(?)',
        bindings: [expectedLockName],
        conn: pooledConn,
      },
    ]);
  });

  it.each([['1'], [true], [BigInt(1)]])(
    'accepts truthy driver representation %p from GET_LOCK',
    async (acquiredValue) => {
      const { db, client, pooledConn } = createMockDb({
        async onRaw(sql) {
          if (sql.includes('GET_LOCK')) {
            return [[{ acquired: acquiredValue }], []];
          }
          return [[], []];
        },
      });
      const dialect = new MysqlDialect(db);

      await expect(
        dialect.withMigrationLock('strapi_migrations_internal', async () => 'acquired')
      ).resolves.toBe('acquired');

      expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
    }
  );

  it('throws a timeout error and releases connection without RELEASE_LOCK when GET_LOCK returns 0', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      onRaw: async () => [[{ acquired: 0 }], []],
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn();

    await expect(
      dialect.withMigrationLock('strapi_migrations_internal', fn, { timeoutSeconds: 15 })
    ).rejects.toThrow(
      'Timed out after 15s waiting to acquire MySQL migration lock "strapi_migrations_internal".'
    );

    expect(fn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.sql)).toEqual(['SELECT GET_LOCK(?, ?) AS acquired']);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('throws a failure error and releases connection without RELEASE_LOCK when GET_LOCK returns NULL', async () => {
    const { db, client, calls, pooledConn } = createMockDb({
      onRaw: async () => [[{ acquired: null }], []],
    });
    const dialect = new MysqlDialect(db);
    const fn = jest.fn();

    await expect(dialect.withMigrationLock('strapi_migrations_internal', fn)).rejects.toThrow(
      'Failed to acquire MySQL migration lock "strapi_migrations_internal" (GET_LOCK returned null).'
    );

    expect(fn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.sql)).toEqual(['SELECT GET_LOCK(?, ?) AS acquired']);
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });

  it('releases the lock and preserves the original error when callback and RELEASE_LOCK both fail', async () => {
    const { db, client, pooledConn, logger } = createMockDb({
      async onRaw(sql) {
        if (sql.includes('GET_LOCK')) {
          return [[{ acquired: 1 }], []];
        }
        throw new Error('unlock failed');
      },
    });
    const dialect = new MysqlDialect(db);
    const originalError = new Error('migration error');

    await expect(
      dialect.withMigrationLock('strapi_migrations_internal', async () => {
        throw originalError;
      })
    ).rejects.toBe(originalError);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to release migration lock "strapi_migrations_internal"')
    );
    expect(client.releaseConnection).toHaveBeenCalledWith(pooledConn);
  });
});

describe('SqliteDialect.withMigrationLock', () => {
  it('runs the callback directly without acquiring a lock connection', async () => {
    const { db, client, calls } = createMockDb();
    const dialect = new SqliteDialect(db);

    const result = await dialect.withMigrationLock('strapi_migrations_internal', async () => 'ok');

    expect(result).toBe('ok');
    expect(client.acquireConnection).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('propagates errors from the callback directly', async () => {
    const { db } = createMockDb();
    const dialect = new SqliteDialect(db);
    const err = new Error('sqlite migration failed');

    await expect(
      dialect.withMigrationLock('strapi_migrations_internal', async () => {
        throw err;
      })
    ).rejects.toBe(err);
  });
});
