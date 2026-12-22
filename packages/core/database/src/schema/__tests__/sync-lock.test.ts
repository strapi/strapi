import { createSchemaProvider } from '../index';

describe('schema.sync locking', () => {
  const createMockDb = (opts?: {
    hasPendingMigrations?: () => boolean;
    storedHash?: () => string | null;
    onMigrationsUp?: () => Promise<void>;
    onUpdateSchema?: () => Promise<void>;
    withMigrationLock?: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
    migrationLock?: boolean | { enabled?: boolean; allowUnlocked?: boolean; timeoutMs?: number };
  }) => {
    const withMigrationLock = jest.fn(
      opts?.withMigrationLock ?? (async (_name: string, fn: () => Promise<unknown>) => fn())
    );

    const db: any = {
      config: {
        settings: {
          migrationLock: opts && 'migrationLock' in opts ? opts.migrationLock : true,
        },
      },
      metadata: new Map(),
      runInPhase: jest.fn(async (_phase: string, fn: () => Promise<unknown>) => fn()),
      dialect: {
        withMigrationLock,
        schemaInspector: {
          getSchema: jest.fn().mockResolvedValue({ tables: [] }),
        },
      },
      migrations: {
        shouldRun: jest.fn(async () => opts?.hasPendingMigrations?.() ?? false),
        up: jest.fn(async () => {
          await opts?.onMigrationsUp?.();
        }),
      },
      getSchemaConnection: jest.fn().mockReturnValue({
        hasTable: jest.fn().mockResolvedValue(true),
        createTable: jest.fn().mockResolvedValue(undefined),
      }),
      getConnection: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          from: jest.fn().mockReturnValue({
            orderBy: jest.fn().mockReturnValue({
              first: jest.fn(async () => (opts?.storedHash?.() ? { id: 1 } : undefined)),
            }),
            where: jest.fn().mockReturnValue({
              first: jest.fn(async () => {
                const hash = opts?.storedHash?.();
                return hash ? { id: 1, hash, schema: { tables: [] }, time: new Date() } : undefined;
              }),
            }),
          }),
        }),
        delete: jest.fn().mockResolvedValue(undefined),
        insert: jest.fn().mockReturnValue({
          into: jest.fn().mockResolvedValue(undefined),
        }),
      }),
    };

    return { db, withMigrationLock };
  };

  it('fast-paths unchanged boots without acquiring a migration lock', async () => {
    let expectedHash = '';
    const { db, withMigrationLock } = createMockDb({
      hasPendingMigrations: () => false,
      storedHash: () => expectedHash,
    });

    const provider = createSchemaProvider(db);
    expectedHash = provider.schemaStorage.hashSchema(provider.schema);

    const status = await provider.sync();

    expect(status).toBe('UNCHANGED');
    expect(withMigrationLock).not.toHaveBeenCalled();
  });

  it('holds one lock across migrations.up() and syncSchema() and lets a waiting instance re-check and skip both', async () => {
    let pending = true;
    let persistedHash: string | null = null;
    const events: string[] = [];

    // Simple async mutex to simulate two instances contending on the same DB lock.
    let tail = Promise.resolve();
    const mutex = async <T>(_name: string, fn: () => Promise<T>): Promise<T> => {
      const prev = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;
      try {
        return await fn();
      } finally {
        release();
      }
    };

    const { db: dbA, withMigrationLock: lockA } = createMockDb({
      hasPendingMigrations: () => pending,
      storedHash: () => persistedHash,
      withMigrationLock: mutex,
      async onMigrationsUp() {
        events.push('A:migrations.up');
        pending = false;
      },
    });
    const { db: dbB, withMigrationLock: lockB } = createMockDb({
      hasPendingMigrations: () => pending,
      storedHash: () => persistedHash,
      withMigrationLock: mutex,
      async onMigrationsUp() {
        events.push('B:migrations.up');
      },
    });

    const providerA = createSchemaProvider(dbA);
    const providerB = createSchemaProvider(dbB);

    providerA.syncSchema = jest.fn(async () => {
      events.push('A:syncSchema');
      persistedHash = providerA.schemaStorage.hashSchema(providerA.schema);
      return 'CHANGED';
    });
    providerB.syncSchema = jest.fn(async () => {
      events.push('B:syncSchema');
      return 'CHANGED';
    });

    const [statusA, statusB] = await Promise.all([providerA.sync(), providerB.sync()]);

    expect(statusA).toBe('CHANGED');
    expect(statusB).toBe('UNCHANGED');
    expect(events).toEqual(['A:migrations.up', 'A:syncSchema']);
    expect(lockA).toHaveBeenCalledTimes(1);
    expect(lockB).toHaveBeenCalledTimes(1);
    expect(providerB.syncSchema).not.toHaveBeenCalled();
  });

  it('skips locking and avoids duplicate shouldRun/read calls when settings.migrationLock is off (default)', async () => {
    const { db, withMigrationLock } = createMockDb({
      migrationLock: undefined,
      hasPendingMigrations: () => false,
      storedHash: () => 'stale-hash',
    });

    const provider = createSchemaProvider(db);
    const readSpy = jest.spyOn(provider.schemaStorage, 'read');
    provider.syncSchema = jest.fn(async () => 'CHANGED');

    const status = await provider.sync();

    expect(status).toBe('CHANGED');
    expect(withMigrationLock).not.toHaveBeenCalled();
    expect(db.migrations.shouldRun).toHaveBeenCalledTimes(1);
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(provider.syncSchema).toHaveBeenCalledTimes(1);
  });
});
