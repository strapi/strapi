import path from 'path';
import os from 'os';
import fse from 'fs-extra';

import { createStorage } from '../storage';
import { createTestSql } from '../../__tests__/sql.test.utils';

import { Database } from '../..';

jest.mock('../internal-migrations', () => ({ internalMigrations: [] }));

describe('createStorage', () => {
  let workDir: string;
  let db: Database;
  let t: ReturnType<typeof createTestSql>;
  let tableName: string;
  let storage: ReturnType<typeof createStorage>;

  beforeEach(() => {
    workDir = fse.mkdtempSync(path.join(os.tmpdir(), 'migrations-storage-'));
    db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: path.join(workDir, 'test.db') },
      },
      settings: {
        migrations: { dir: path.join(workDir, 'migrations') },
      },
    });
    t = createTestSql(db);

    tableName = 'migrations';
    storage = createStorage({ db, tableName });
  });

  afterEach(async () => {
    await db.destroy();
    fse.removeSync(workDir);
  });

  describe('logMigration', () => {
    it('should insert a new migration log', async () => {
      const name = '20220101120000_create_users_table';
      await storage.executed(); // creates the table

      await storage.logMigration({ name });

      const rows = await t.select(tableName, ['name', 'time']);
      expect(rows).toEqual([{ name, time: expect.anything() }]);
    });
  });

  describe('unlogMigration', () => {
    it('should delete a migration log', async () => {
      const name = '20220101120000_create_users_table';
      const other = '20220101130000_create_posts_table';
      await storage.executed();
      await storage.logMigration({ name });
      await storage.logMigration({ name: other });

      await storage.unlogMigration({ name });

      expect(await t.select(tableName, ['name'])).toEqual([{ name: other }]);
    });
  });

  describe('executed', () => {
    it('should create migration table if it does not exist', async () => {
      expect(await t.hasTable(tableName)).toBe(false);

      await storage.executed();

      expect(await t.hasTable(tableName)).toBe(true);
      expect(await t.hasColumn(tableName, 'id')).toBe(true);
      expect(await t.hasColumn(tableName, 'name')).toBe(true);
      expect(await t.hasColumn(tableName, 'time')).toBe(true);
    });

    it('should return an empty array if no migration has been executed', async () => {
      expect(await storage.executed()).toEqual([]);
      // once the table exists too
      expect(await storage.executed()).toEqual([]);
    });

    it('should return an array of executed migration names, oldest first', async () => {
      await storage.executed();
      await t.insert(tableName, [
        { name: '20220101130000_create_posts_table', time: '2022-01-01 13:00:00' },
        { name: '20220101120000_create_users_table', time: '2022-01-01 12:00:00' },
      ]);

      const result = await storage.executed();

      expect(result).toEqual([
        '20220101120000_create_users_table',
        '20220101130000_create_posts_table',
      ]);
    });
  });
});
