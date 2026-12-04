import path from 'path';
import os from 'os';

import fse from 'fs-extra';

import { Database } from '../..';
import type { Transaction } from '../../connection';
import { createTestSql } from '../../__tests__/sql.test.utils';

import { createUserMigrationProvider } from '../users';
import { createInternalMigrationProvider } from '../internal';
import { createMigrationsProvider } from '../index';
import { createStorage } from '../storage';

jest.mock('../internal-migrations', () => ({
  internalMigrations: [],
}));

const createTestDatabase = (options: { runMigrations?: boolean; migrationsDir: string }) => {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };

  const db = new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: ':memory:' },
    },
    settings: {
      runMigrations: options.runMigrations ?? true,
      migrations: {
        dir: options.migrationsDir,
      },
    },
    logger,
  });

  return { db, sqlite: createTestSql(db), logger };
};

/** A user migration file, run with the migration transaction as its first argument */
const writeJsMigration = async (dir: string, filename: string, tableName: string) => {
  await fse.writeFile(
    path.join(dir, filename),
    `module.exports = {
      async up(trx) {
        await trx.execute('CREATE TABLE "${tableName}" ("id" integer PRIMARY KEY AUTOINCREMENT)');
      },
      async down(trx) {
        await trx.execute('DROP TABLE "${tableName}"');
      },
    };`
  );
};

describe('migration providers', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-user-migrations-'));
  });

  afterEach(async () => {
    await fse.remove(tempDir);
  });

  describe('createUserMigrationProvider', () => {
    it('respects runMigrations and discovers js files from the configured directory', async () => {
      await writeJsMigration(tempDir, '001-create.js', 'widgets');

      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir, runMigrations: false });
      const provider = createUserMigrationProvider(db);

      await expect(provider.shouldRun()).resolves.toBe(false);

      db.config.settings.runMigrations = true;
      await expect(provider.shouldRun()).resolves.toBe(true);

      await provider.up();
      expect(await sqlite.hasTable('widgets')).toBe(true);
      expect(await sqlite.select('strapi_migrations', ['name'])).toEqual([
        { name: '001-create.js' },
      ]);

      await provider.up();
      expect(await sqlite.select('strapi_migrations', ['name'])).toEqual([
        { name: '001-create.js' },
      ]);

      await provider.down();
      expect(await sqlite.hasTable('widgets')).toBe(false);
      expect(await sqlite.select('strapi_migrations', ['name'])).toEqual([]);

      await db.destroy();
    });

    it('runs multiple user migrations in alphabetical filename order', async () => {
      await writeJsMigration(tempDir, '002-second.js', 'second_table');
      await writeJsMigration(tempDir, '001-first.js', 'first_table');

      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir });
      const provider = createUserMigrationProvider(db);

      await provider.up();

      expect(await sqlite.hasTable('first_table')).toBe(true);
      expect(await sqlite.hasTable('second_table')).toBe(true);
      expect(await sqlite.select('strapi_migrations', ['name'], {}, 'id')).toEqual([
        { name: '001-first.js' },
        { name: '002-second.js' },
      ]);

      await db.destroy();
    });

    it('skips user migrations already recorded in strapi_migrations', async () => {
      await writeJsMigration(tempDir, '001-create.js', 'widgets');

      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir });
      const storage = createStorage({ db, tableName: 'strapi_migrations' });
      await storage.executed();
      await storage.logMigration({ name: '001-create.js' });

      const provider = createUserMigrationProvider(db);

      await expect(provider.shouldRun()).resolves.toBe(false);
      await provider.up();

      expect(await sqlite.hasTable('widgets')).toBe(false);
      expect(await sqlite.select('strapi_migrations', ['name'])).toEqual([
        { name: '001-create.js' },
      ]);

      await db.destroy();
    });

    it('runs only pending user migrations when some are already logged', async () => {
      await writeJsMigration(tempDir, '001-first.js', 'first_table');
      await writeJsMigration(tempDir, '002-second.js', 'second_table');

      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir });
      const storage = createStorage({ db, tableName: 'strapi_migrations' });
      await storage.executed();
      await storage.logMigration({ name: '001-first.js' });

      const provider = createUserMigrationProvider(db);

      await expect(provider.shouldRun()).resolves.toBe(true);
      await provider.up();

      expect(await sqlite.hasTable('first_table')).toBe(false);
      expect(await sqlite.hasTable('second_table')).toBe(true);
      expect(await sqlite.select('strapi_migrations', ['name'], {}, 'name')).toEqual([
        { name: '001-first.js' },
        { name: '002-second.js' },
      ]);

      await db.destroy();
    });

    it('applies sql migrations and records the filename', async () => {
      await fse.writeFile(
        path.join(tempDir, '001-notes.sql'),
        'CREATE TABLE notes (id INTEGER PRIMARY KEY);'
      );

      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir });
      const provider = createUserMigrationProvider(db);

      await provider.up();

      expect(await sqlite.hasTable('notes')).toBe(true);
      expect(await sqlite.select('strapi_migrations', ['name'])).toEqual([
        { name: '001-notes.sql' },
      ]);

      await db.destroy();
    });

    it('does not log a failed user migration and does not continue to later ones', async () => {
      await fse.writeFile(
        path.join(tempDir, '001-ok.js'),
        `module.exports = {
          async up(trx) {
            await trx.execute('CREATE TABLE "ok_table" ("id" integer PRIMARY KEY AUTOINCREMENT)');
          },
          async down() { /* noop */ },
        };`
      );
      await fse.writeFile(
        path.join(tempDir, '002-fail.js'),
        `module.exports = {
          async up() {
            throw new Error('intentional failure');
          },
          async down() { /* noop */ },
        };`
      );
      await writeJsMigration(tempDir, '003-skip.js', 'skip_table');

      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir });
      const provider = createUserMigrationProvider(db);

      await expect(provider.up()).rejects.toThrow('intentional failure');

      expect(await sqlite.hasTable('ok_table')).toBe(true);
      expect(await sqlite.hasTable('skip_table')).toBe(false);
      expect(await sqlite.select('strapi_migrations', ['name'])).toEqual([{ name: '001-ok.js' }]);

      await db.destroy();
    });
  });

  describe('createInternalMigrationProvider', () => {
    it('runs registered migrations through the internal storage table', async () => {
      const { db, sqlite, logger } = createTestDatabase({ migrationsDir: tempDir });
      const provider = createInternalMigrationProvider(db);

      await provider.register({
        name: 'test-internal',
        async up(trx) {
          await createTestSql(db, trx).createTable('internal_only', ['id']);
        },
        async down(trx) {
          await createTestSql(db, trx).dropTable('internal_only');
        },
      });

      await expect(provider.shouldRun()).resolves.toBe(true);
      await provider.up();
      expect(await sqlite.hasTable('internal_only')).toBe(true);
      expect(await sqlite.select('strapi_migrations_internal', ['name'])).toEqual([
        { name: 'test-internal' },
      ]);
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({
          level: 'info',
          message: '[internal migration]: migrating test-internal',
        })
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({
          level: 'info',
          message: expect.stringMatching(
            /^\[internal migration\]: migrated test-internal \(\d+\.\d{3}s\)$/
          ),
        })
      );
      expect(logger.debug).not.toHaveBeenCalled();

      await db.destroy();
    });

    it('skips registered internal migrations already recorded in storage', async () => {
      const { db, sqlite, logger } = createTestDatabase({ migrationsDir: tempDir });
      const up = jest.fn(async (trx: Transaction) => {
        await createTestSql(db, trx).createTable('should_not_exist', ['id']);
      });

      const storage = createStorage({ db, tableName: 'strapi_migrations_internal' });
      await storage.executed();
      await storage.logMigration({ name: 'already-applied' });

      const provider = createInternalMigrationProvider(db);
      await provider.register({
        name: 'already-applied',
        up,
        async down() {
          /* noop */
        },
      });

      await expect(provider.shouldRun()).resolves.toBe(false);
      await provider.up();

      expect(up).not.toHaveBeenCalled();
      expect(await sqlite.hasTable('should_not_exist')).toBe(false);
      expect(await sqlite.select('strapi_migrations_internal', ['name'])).toEqual([
        { name: 'already-applied' },
      ]);
      expect(logger.info).not.toHaveBeenCalled();
      expect(logger.debug).not.toHaveBeenCalled();

      await db.destroy();
    });

    it('runs registered migrations in registration order and only pending ones', async () => {
      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir });
      const provider = createInternalMigrationProvider(db);
      const order: string[] = [];

      await provider.register({
        name: 'internal-a',
        async up() {
          order.push('a');
        },
        async down() {
          /* noop */
        },
      });
      await provider.register({
        name: 'internal-b',
        async up() {
          order.push('b');
        },
        async down() {
          /* noop */
        },
      });

      const storage = createStorage({ db, tableName: 'strapi_migrations_internal' });
      await storage.executed();
      await storage.logMigration({ name: 'internal-a' });

      await expect(provider.shouldRun()).resolves.toBe(true);
      await provider.up();

      expect(order).toEqual(['b']);
      expect(await sqlite.select('strapi_migrations_internal', ['name'], {}, 'name')).toEqual([
        { name: 'internal-a' },
        { name: 'internal-b' },
      ]);

      await db.destroy();
    });
  });

  describe('createMigrationsProvider', () => {
    it('runs user migrations before internal migrations', async () => {
      await writeJsMigration(tempDir, '001-user.js', 'user_table');

      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir });
      const provider = createMigrationsProvider(db);

      await provider.providers.internal.register({
        name: 'after-user',
        async up(trx) {
          const trxSql = createTestSql(db, trx);
          const hasUserTable = await trxSql.hasTable('user_table');
          if (!hasUserTable) {
            throw new Error('internal migration ran before user migration');
          }

          await trxSql.createTable('internal_table', ['id']);
        },
        async down(trx) {
          await createTestSql(db, trx).dropTable('internal_table');
        },
      });

      await provider.up();

      expect(await sqlite.hasTable('user_table')).toBe(true);
      expect(await sqlite.hasTable('internal_table')).toBe(true);

      await db.destroy();
    });

    it('shouldRun is false when user and internal providers have nothing pending', async () => {
      const { db, sqlite } = createTestDatabase({ migrationsDir: tempDir });
      const provider = createMigrationsProvider(db);

      await expect(provider.shouldRun()).resolves.toBe(false);
      await provider.up();

      expect(await sqlite.hasTable('strapi_migrations')).toBe(true);
      expect(await sqlite.hasTable('strapi_migrations_internal')).toBe(true);

      await db.destroy();
    });

    it('exposes createFileBuilder and forwards down to pending providers', async () => {
      const { db } = createTestDatabase({ migrationsDir: tempDir });
      const provider = createMigrationsProvider(db);

      expect(provider.createFileBuilder().hasChanges()).toBe(false);

      const internalDown = jest.spyOn(provider.providers.internal, 'down').mockResolvedValue();
      jest.spyOn(provider.providers.internal, 'shouldRun').mockResolvedValue(true);

      await provider.down();
      expect(internalDown).toHaveBeenCalledTimes(1);

      await db.destroy();
    });
  });
});
