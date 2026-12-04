import path from 'path';
import os from 'os';

import fse from 'fs-extra';

import { Database } from '../..';
import { createTestSql } from '../../__tests__/sql.test.utils';
import { migrationResolver } from '../resolver';
import { createStorage } from '../storage';
import { wrapTransaction } from '../common';

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

const createDb = () =>
  new Database({
    connection: { client: 'sqlite', connection: { filename: ':memory:' } },
    settings: { migrations: { dir: os.tmpdir() } },
    logger: silentLogger,
  });

describe('migrationResolver', () => {
  let tempDir: string;
  let db: Database;

  beforeEach(async () => {
    tempDir = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-migration-resolver-'));
    db = createDb();
  });

  afterEach(async () => {
    await db.destroy();
    await fse.remove(tempDir);
  });

  it('throws when the migration path is missing', () => {
    expect(() => migrationResolver({ name: 'missing.js', context: { db } })).toThrow(
      'Migration missing.js has no path'
    );
  });

  it('runs js migrations inside a transaction', async () => {
    const migrationPath = path.join(tempDir, '001-create.js');
    await fse.writeFile(
      migrationPath,
      `module.exports = {
        async up(trx) {
          await trx.execute('create table items (id integer primary key autoincrement)');
        },
        async down(trx) {
          await trx.execute('drop table items');
        },
      };`
    );

    const migration = migrationResolver({
      name: path.basename(migrationPath),
      path: migrationPath,
      context: { db },
    });

    const transaction = jest.spyOn(db, 'transaction');

    await migration.up();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(await createTestSql(db).hasTable('items')).toBe(true);

    await migration.down();
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(await createTestSql(db).hasTable('items')).toBe(false);
  });

  it('runs sql migrations and rejects down', async () => {
    const migrationPath = path.join(tempDir, '001-create.sql');
    await fse.writeFile(migrationPath, 'CREATE TABLE notes (id INTEGER PRIMARY KEY);');

    const migration = migrationResolver({
      name: path.basename(migrationPath),
      path: migrationPath,
      context: { db },
    });

    await migration.up();
    expect(await createTestSql(db).hasTable('notes')).toBe(true);
    await expect(migration.down()).rejects.toThrow('Down migration is not supported for sql files');
  });
});

describe('wrapTransaction', () => {
  it('rolls back when the migration throws', async () => {
    const db = createDb();
    const testSql = createTestSql(db);
    await testSql.createTable('items', ['id', ['name', 'string']]);

    const wrapped = wrapTransaction(db)(async (trx) => {
      await trx.execute(`insert into items (name) values ('kept?')`);
      throw new Error('rollback me');
    });

    await expect(wrapped()).rejects.toThrow('rollback me');
    expect(await testSql.select('items')).toEqual([]);
    await db.destroy();
  });
});

describe('createStorage integration', () => {
  it('creates the table and tracks executed migrations', async () => {
    const db = createDb();

    const storage = createStorage({ db, tableName: 'strapi_migrations_test' });

    await expect(storage.executed()).resolves.toEqual([]);
    expect(await createTestSql(db).hasTable('strapi_migrations_test')).toBe(true);

    await storage.logMigration({ name: '001-first.js' });
    await storage.logMigration({ name: '002-second.js' });

    await expect(storage.executed()).resolves.toEqual(['001-first.js', '002-second.js']);

    await storage.unlogMigration({ name: '002-second.js' });
    await expect(storage.executed()).resolves.toEqual(['001-first.js']);

    await db.destroy();
  });
});
