import { createMigrationRunner } from '../runner';

import type { RunnableMigration } from '../runner';

describe('createMigrationRunner', () => {
  const createMocks = (migrations: RunnableMigration[], executed: string[] = []) => {
    const storage = {
      executed: jest.fn().mockResolvedValue([...executed]),
      logMigration: jest.fn().mockResolvedValue(undefined),
      unlogMigration: jest.fn().mockResolvedValue(undefined),
    };

    const logger = {
      info: jest.fn(),
    };

    const runner = createMigrationRunner({
      storage,
      logger,
      getMigrations: jest.fn().mockResolvedValue(migrations),
    });

    return { runner, storage, logger };
  };

  const migrations: RunnableMigration[] = [
    {
      name: '001-first.js',
      up: jest.fn().mockResolvedValue(undefined),
      down: jest.fn().mockResolvedValue(undefined),
    },
    {
      name: '002-second.js',
      up: jest.fn().mockResolvedValue(undefined),
      down: jest.fn().mockResolvedValue(undefined),
    },
    {
      name: '003-third.js',
      up: jest.fn().mockResolvedValue(undefined),
      down: jest.fn().mockResolvedValue(undefined),
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('pending', () => {
    it('returns empty when all migrations are executed', async () => {
      const { runner } = createMocks(migrations, ['001-first.js', '002-second.js', '003-third.js']);

      await expect(runner.pending()).resolves.toEqual([]);
    });

    it('returns unexecuted migrations in definition order', async () => {
      const { runner } = createMocks(migrations, ['001-first.js']);

      await expect(runner.pending()).resolves.toEqual([
        { name: '002-second.js', path: undefined },
        { name: '003-third.js', path: undefined },
      ]);
    });
  });

  describe('up', () => {
    it('runs pending migrations sequentially and logs each', async () => {
      const { runner, storage, logger } = createMocks(migrations);

      await runner.up();

      expect(migrations[0].up).toHaveBeenCalledTimes(1);
      expect(migrations[1].up).toHaveBeenCalledTimes(1);
      expect(migrations[2].up).toHaveBeenCalledTimes(1);
      expect(storage.logMigration).toHaveBeenNthCalledWith(1, { name: '001-first.js' });
      expect(storage.logMigration).toHaveBeenNthCalledWith(2, { name: '002-second.js' });
      expect(storage.logMigration).toHaveBeenNthCalledWith(3, { name: '003-third.js' });
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'migrating', name: '001-first.js' })
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'migrated', name: '003-third.js' })
      );
    });

    it('wraps up failures with migration name, direction, and cause', async () => {
      const cause = new Error('boom');
      const failingMigrations: RunnableMigration[] = [
        {
          name: '001-first.js',
          up: jest.fn().mockResolvedValue(undefined),
          down: jest.fn(),
        },
        {
          name: '002-second.js',
          up: jest.fn().mockRejectedValue(cause),
          down: jest.fn(),
        },
        {
          name: '003-third.js',
          up: jest.fn().mockResolvedValue(undefined),
          down: jest.fn(),
        },
      ];

      const { runner, storage } = createMocks(failingMigrations);

      await expect(runner.up()).rejects.toMatchObject({
        message: 'Migration 002-second.js (up) failed: Original error: boom',
        cause,
      });

      expect(failingMigrations[0].up).toHaveBeenCalledTimes(1);
      expect(failingMigrations[1].up).toHaveBeenCalledTimes(1);
      expect(failingMigrations[2].up).not.toHaveBeenCalled();
      expect(storage.logMigration).toHaveBeenCalledTimes(1);
      expect(storage.logMigration).toHaveBeenCalledWith({ name: '001-first.js' });
    });

    it('is idempotent when re-run after successful up', async () => {
      const executed: string[] = [];
      const storage = {
        executed: jest.fn().mockImplementation(async () => [...executed]),
        logMigration: jest.fn().mockImplementation(async ({ name }: { name: string }) => {
          executed.push(name);
        }),
        unlogMigration: jest.fn(),
      };

      const runner = createMigrationRunner({
        storage,
        logger: { info: jest.fn() },
        getMigrations: jest.fn().mockResolvedValue(migrations),
      });

      await runner.up();
      await runner.up();

      expect(migrations[0].up).toHaveBeenCalledTimes(1);
      expect(migrations[1].up).toHaveBeenCalledTimes(1);
      expect(migrations[2].up).toHaveBeenCalledTimes(1);
    });
  });

  describe('down', () => {
    it('reverts the last executed migration in definition order', async () => {
      const { runner, storage, logger } = createMocks(migrations, [
        '001-first.js',
        '002-second.js',
      ]);

      await runner.down();

      expect(migrations[1].down).toHaveBeenCalledTimes(1);
      expect(migrations[0].down).not.toHaveBeenCalled();
      expect(storage.unlogMigration).toHaveBeenCalledWith({ name: '002-second.js' });
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'reverting', name: '002-second.js' })
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'reverted', name: '002-second.js' })
      );
    });

    it('wraps down failures with migration name, direction, and cause', async () => {
      const cause = new Error('revert failed');
      const failingMigrations: RunnableMigration[] = [
        {
          name: '001-first.js',
          up: jest.fn(),
          down: jest.fn().mockRejectedValue(cause),
        },
      ];

      const { runner, storage } = createMocks(failingMigrations, ['001-first.js']);

      await expect(runner.down()).rejects.toMatchObject({
        message: 'Migration 001-first.js (down) failed: Original error: revert failed',
        cause,
      });
      expect(storage.unlogMigration).not.toHaveBeenCalled();
    });

    it('does nothing when no migrations have been executed', async () => {
      const { runner, storage } = createMocks(migrations);

      await runner.down();

      expect(storage.unlogMigration).not.toHaveBeenCalled();
      migrations.forEach((migration) => {
        expect(migration.down).not.toHaveBeenCalled();
      });
    });
  });

  describe('phases', () => {
    it('runs each migration inside withPhase with its name', async () => {
      const phases: string[] = [];
      const runner = createMigrationRunner({
        storage: {
          executed: jest.fn().mockResolvedValue([]),
          logMigration: jest.fn().mockResolvedValue(undefined),
          unlogMigration: jest.fn().mockResolvedValue(undefined),
        },
        logger: { info: jest.fn() },
        getMigrations: jest.fn().mockResolvedValue(migrations),
        async withPhase(phase, fn) {
          phases.push(phase);
          return fn();
        },
      });

      await runner.up();

      expect(phases).toEqual([
        'migration 001-first.js',
        'migration 002-second.js',
        'migration 003-third.js',
      ]);
    });

    const createOrderedRunner = (executed: string[]) => {
      const calls: string[] = [];

      const orderedMigrations: RunnableMigration[] = ['001-first.js', '002-second.js'].map(
        (name) => ({
          name,
          async up() {
            calls.push(`up:${name}`);
          },
          async down() {
            calls.push(`down:${name}`);
          },
        })
      );

      const runner = createMigrationRunner({
        storage: {
          executed: jest.fn().mockResolvedValue(executed),
          logMigration: jest.fn().mockResolvedValue(undefined),
          unlogMigration: jest.fn().mockResolvedValue(undefined),
        },
        logger: { info: jest.fn() },
        getMigrations: jest.fn().mockResolvedValue(orderedMigrations),
        async withPhase(phase, fn) {
          calls.push(`enter:${phase}`);
          const result = await fn();
          calls.push(`exit:${phase}`);
          return result;
        },
      });

      return { runner, calls };
    };

    it('runs each up body inside its own labelled call', async () => {
      const { runner, calls } = createOrderedRunner([]);

      await runner.up();

      expect(calls).toEqual([
        'enter:migration 001-first.js',
        'up:001-first.js',
        'exit:migration 001-first.js',
        'enter:migration 002-second.js',
        'up:002-second.js',
        'exit:migration 002-second.js',
      ]);
    });

    it('runs the down body inside a labelled call with the migration name', async () => {
      const { runner, calls } = createOrderedRunner(['001-first.js', '002-second.js']);

      await runner.down();

      expect(calls).toEqual([
        'enter:migration 002-second.js',
        'down:002-second.js',
        'exit:migration 002-second.js',
      ]);
    });
  });

  describe('locking', () => {
    const createMutex = () => {
      let tail = Promise.resolve();
      return async <T>(fn: () => Promise<T>): Promise<T> => {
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
    };

    it('acquires and releases the lock around up and reads executed migrations inside the lock', async () => {
      const events: string[] = [];
      const runner = createMigrationRunner({
        storage: {
          executed: jest.fn().mockImplementation(async () => {
            events.push('executed');
            return [];
          }),
          logMigration: jest.fn().mockImplementation(async ({ name }: { name: string }) => {
            events.push(`log:${name}`);
          }),
          unlogMigration: jest.fn(),
        },
        logger: { info: jest.fn() },
        getMigrations: jest.fn().mockResolvedValue([
          {
            name: '001-first.js',
            async up() {
              events.push('up:001-first.js');
            },
            down: jest.fn(),
          },
        ]),
        async withLock(fn) {
          events.push('lock:acquire');
          try {
            return await fn();
          } finally {
            events.push('lock:release');
          }
        },
      });

      await runner.up();

      expect(events).toEqual([
        'lock:acquire',
        'executed',
        'up:001-first.js',
        'log:001-first.js',
        'lock:release',
      ]);
    });

    it('acquires and releases the lock around down and reads executed migrations inside the lock', async () => {
      const events: string[] = [];
      const runner = createMigrationRunner({
        storage: {
          executed: jest.fn().mockImplementation(async () => {
            events.push('executed');
            return ['001-first.js'];
          }),
          logMigration: jest.fn(),
          unlogMigration: jest.fn().mockImplementation(async ({ name }: { name: string }) => {
            events.push(`unlog:${name}`);
          }),
        },
        logger: { info: jest.fn() },
        getMigrations: jest.fn().mockResolvedValue([
          {
            name: '001-first.js',
            up: jest.fn(),
            async down() {
              events.push('down:001-first.js');
            },
          },
        ]),
        async withLock(fn) {
          events.push('lock:acquire');
          try {
            return await fn();
          } finally {
            events.push('lock:release');
          }
        },
      });

      await runner.down();

      expect(events).toEqual([
        'lock:acquire',
        'executed',
        'down:001-first.js',
        'unlog:001-first.js',
        'lock:release',
      ]);
    });

    it('releases the lock when a migration fails without masking the original error', async () => {
      const events: string[] = [];
      const cause = new Error('migration boom');

      const runner = createMigrationRunner({
        storage: {
          executed: jest.fn().mockResolvedValue([]),
          logMigration: jest.fn(),
          unlogMigration: jest.fn(),
        },
        logger: { info: jest.fn() },
        getMigrations: jest.fn().mockResolvedValue([
          {
            name: '001-fail.js',
            up: jest.fn().mockRejectedValue(cause),
            down: jest.fn(),
          },
        ]),
        async withLock(fn) {
          events.push('lock:acquire');
          try {
            return await fn();
          } finally {
            events.push('lock:release');
          }
        },
      });

      await expect(runner.up()).rejects.toMatchObject({
        message: 'Migration 001-fail.js (up) failed: Original error: migration boom',
        cause,
      });

      expect(events).toEqual(['lock:acquire', 'lock:release']);
    });

    it('serializes concurrent runners so the second waits, re-checks executed migrations, and skips them', async () => {
      const withLock = createMutex();
      const executed: string[] = [];
      const order: string[] = [];

      const storage = {
        executed: jest.fn().mockImplementation(async () => [...executed]),
        logMigration: jest.fn().mockImplementation(async ({ name }: { name: string }) => {
          executed.push(name);
        }),
        unlogMigration: jest.fn(),
      };

      let startedFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        startedFirst = resolve;
      });
      let finishFirst!: () => void;
      const allowFirstToFinish = new Promise<void>((resolve) => {
        finishFirst = resolve;
      });

      const runCount = { first: 0, second: 0 };

      const createConcurrentRunner = (label: string) =>
        createMigrationRunner({
          storage,
          logger: { info: jest.fn() },
          withLock,
          getMigrations: async () => [
            {
              name: '001-slow.js',
              async up() {
                runCount.first += 1;
                order.push(`${label}:start:001-slow.js`);
                startedFirst();
                await allowFirstToFinish;
                order.push(`${label}:end:001-slow.js`);
              },
              down: jest.fn(),
            },
            {
              name: '002-follow-up.js',
              async up() {
                runCount.second += 1;
                order.push(`${label}:run:002-follow-up.js`);
              },
              down: jest.fn(),
            },
          ],
        });

      const runnerA = createConcurrentRunner('A');
      const runnerB = createConcurrentRunner('B');

      const promiseA = runnerA.up().then((applied) => {
        order.push('A:done');
        return applied;
      });

      await firstStarted;

      // Runner B boots while Runner A is in the middle of 001-slow.js (not yet logged).
      const promiseB = runnerB.up().then((applied) => {
        order.push('B:done');
        return applied;
      });

      finishFirst();

      const [appliedA, appliedB] = await Promise.all([promiseA, promiseB]);

      expect(runCount).toEqual({ first: 1, second: 1 });
      expect(executed).toEqual(['001-slow.js', '002-follow-up.js']);
      expect(appliedA.map((m) => m.name)).toEqual(['001-slow.js', '002-follow-up.js']);
      expect(appliedB).toEqual([]);
      expect(order).toEqual([
        'A:start:001-slow.js',
        'A:end:001-slow.js',
        'A:run:002-follow-up.js',
        'A:done',
        'B:done',
      ]);
    });

    it('lets a waiting runner resume remaining migrations after the first runner fails partway', async () => {
      const withLock = createMutex();
      const executed: string[] = [];
      let shouldFailSecond = true;

      const storage = {
        executed: jest.fn().mockImplementation(async () => [...executed]),
        logMigration: jest.fn().mockImplementation(async ({ name }: { name: string }) => {
          executed.push(name);
        }),
        unlogMigration: jest.fn(),
      };

      const calls: string[] = [];

      const makeRunner = (label: string) =>
        createMigrationRunner({
          storage,
          logger: { info: jest.fn() },
          withLock,
          getMigrations: async () => [
            {
              name: '001-ok.js',
              async up() {
                calls.push(`${label}:001`);
              },
              down: jest.fn(),
            },
            {
              name: '002-flaky.js',
              async up() {
                calls.push(`${label}:002`);
                if (shouldFailSecond) {
                  shouldFailSecond = false;
                  throw new Error('transient failure');
                }
              },
              down: jest.fn(),
            },
          ],
        });

      const runnerA = makeRunner('A');
      const runnerB = makeRunner('B');

      const [resultA, resultB] = await Promise.allSettled([runnerA.up(), runnerB.up()]);

      expect(resultA.status).toBe('rejected');
      expect(resultB.status).toBe('fulfilled');
      expect(calls).toEqual(['A:001', 'A:002', 'B:002']);
      expect(executed).toEqual(['001-ok.js', '002-flaky.js']);
    });

    it('logs the completed migration before throwing when assertLockHeld throws and does not start the next migration', async () => {
      let lockLost = false;
      const storage = {
        executed: jest.fn().mockResolvedValue([]),
        logMigration: jest.fn().mockResolvedValue(undefined),
        unlogMigration: jest.fn().mockResolvedValue(undefined),
      };
      const secondUp = jest.fn().mockResolvedValue(undefined);
      const runner = createMigrationRunner({
        storage,
        logger: { info: jest.fn() },
        assertLockHeld() {
          if (lockLost) {
            throw new Error('Lost migration lock');
          }
        },
        getMigrations: async () => [
          {
            name: '001-first.js',
            async up() {
              lockLost = true;
            },
            down: jest.fn(),
          },
          {
            name: '002-second.js',
            up: secondUp,
            down: jest.fn(),
          },
        ],
      });

      await expect(runner.up()).rejects.toThrow('Lost migration lock');
      expect(storage.logMigration).toHaveBeenCalledTimes(1);
      expect(storage.logMigration).toHaveBeenCalledWith({ name: '001-first.js' });
      expect(secondUp).not.toHaveBeenCalled();
    });

    it('unlogs the reverted migration before throwing when assertLockHeld throws in down', async () => {
      let lockLost = false;
      const storage = {
        executed: jest.fn().mockResolvedValue(['001-first.js']),
        logMigration: jest.fn().mockResolvedValue(undefined),
        unlogMigration: jest.fn().mockResolvedValue(undefined),
      };
      const runner = createMigrationRunner({
        storage,
        logger: { info: jest.fn() },
        assertLockHeld() {
          if (lockLost) {
            throw new Error('Lost migration lock');
          }
        },
        getMigrations: async () => [
          {
            name: '001-first.js',
            up: jest.fn(),
            async down() {
              lockLost = true;
            },
          },
        ],
      });

      await expect(runner.down()).rejects.toThrow('Lost migration lock');
      expect(storage.unlogMigration).toHaveBeenCalledTimes(1);
      expect(storage.unlogMigration).toHaveBeenCalledWith({ name: '001-first.js' });
    });
  });
});
