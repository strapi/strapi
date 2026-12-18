import type { MigrationRunnerFn } from './common';
import type { createStorage } from './storage';

export interface MigrationMeta {
  name: string;
  path?: string;
}

export interface RunnableMigration extends MigrationMeta {
  up: MigrationRunnerFn;
  down: MigrationRunnerFn;
}

export interface MigrationRunnerLogger {
  info(message: unknown): void;
}

export interface MigrationRunnerOptions {
  storage: ReturnType<typeof createStorage>;
  logger: MigrationRunnerLogger;
  getMigrations: () => Promise<RunnableMigration[]>;
  /** Labels pool timeout reports with the running migration's name. */
  withPhase?: <T>(phase: string, fn: () => Promise<T>) => Promise<T>;
  /** Serializes concurrent migration runs across instances (wait-then-recheck). */
  withLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Throws if the held migration lock was lost mid-run. */
  assertLockHeld?: () => void;
}

const logEvent = (
  logger: MigrationRunnerLogger,
  event: string,
  name: string,
  extra?: Record<string, unknown>
) => {
  logger.info({ event, name, ...extra });
};

const wrapMigrationError = (name: string, direction: 'up' | 'down', cause: unknown): Error => {
  const causeMessage =
    cause instanceof Error
      ? `Original error: ${cause.message}`
      : `Non-error value thrown. See cause for full value: ${String(cause)}`;

  return new Error(`Migration ${name} (${direction}) failed: ${causeMessage}`, { cause });
};

export const createMigrationRunner = (opts: MigrationRunnerOptions) => {
  const withPhase =
    opts.withPhase ?? (<T>(_phase: string, fn: () => Promise<T>): Promise<T> => fn());
  const withLock = opts.withLock ?? (<T>(fn: () => Promise<T>): Promise<T> => fn());
  const assertLockHeld = opts.assertLockHeld ?? (() => undefined);

  const getPendingMigrations = async (): Promise<RunnableMigration[]> => {
    const [migrations, executedNames] = await Promise.all([
      opts.getMigrations(),
      opts.storage.executed(),
    ]);

    const executedSet = new Set(executedNames);
    return migrations.filter((migration) => !executedSet.has(migration.name));
  };

  const getExecutedMigrations = async (): Promise<RunnableMigration[]> => {
    const [migrations, executedNames] = await Promise.all([
      opts.getMigrations(),
      opts.storage.executed(),
    ]);

    const executedSet = new Set(executedNames);
    return migrations.filter((migration) => executedSet.has(migration.name));
  };

  return {
    async pending(): Promise<MigrationMeta[]> {
      const pending = await getPendingMigrations();
      return pending.map(({ name, path }) => ({ name, path }));
    },

    async up(): Promise<MigrationMeta[]> {
      return withLock(async () => {
        const toBeApplied = await getPendingMigrations();

        for (const migration of toBeApplied) {
          assertLockHeld();
          const start = Date.now();

          logEvent(opts.logger, 'migrating', migration.name);

          try {
            await withPhase(`migration ${migration.name}`, async () => {
              await migration.up();
            });
          } catch (error) {
            throw wrapMigrationError(migration.name, 'up', error);
          }

          await opts.storage.logMigration({ name: migration.name });

          const durationSeconds = (Date.now() - start) / 1000;
          logEvent(opts.logger, 'migrated', migration.name, { durationSeconds });

          assertLockHeld();
        }

        return toBeApplied.map(({ name, path }) => ({ name, path }));
      });
    },

    async down(): Promise<MigrationMeta[]> {
      return withLock(async () => {
        const executedReversed = (await getExecutedMigrations()).slice().reverse();
        const toBeReverted = executedReversed.slice(0, 1);

        for (const migration of toBeReverted) {
          assertLockHeld();
          const start = Date.now();

          logEvent(opts.logger, 'reverting', migration.name);

          try {
            await withPhase(`migration ${migration.name}`, async () => {
              await migration.down();
            });
          } catch (error) {
            throw wrapMigrationError(migration.name, 'down', error);
          }

          await opts.storage.unlogMigration({ name: migration.name });

          const durationSeconds = Number.parseFloat(((Date.now() - start) / 1000).toFixed(3));
          logEvent(opts.logger, 'reverted', migration.name, { durationSeconds });

          assertLockHeld();
        }

        return toBeReverted.map(({ name, path }) => ({ name, path }));
      });
    },
  };
};
