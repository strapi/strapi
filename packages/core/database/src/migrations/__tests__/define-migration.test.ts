import path from 'node:path';
import os from 'node:os';

import fse from 'fs-extra';

import { Database, defineMigration, isStrapiMigration } from '../..';

const createInMemoryDb = (migrationsDir: string) => {
  return new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    },
    settings: {
      runMigrations: true,
      forceMigration: true,
      migrations: { dir: migrationsDir },
    },
    logger: {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    },
  });
};

describe('defineMigration & engine-agnostic MigrationContext', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-define-migration-'));
  });

  afterEach(async () => {
    await fse.remove(tempDir);
  });

  it('validates migration definitions and marks them with version metadata', () => {
    const migration = defineMigration({
      async up() {
        // noop
      },
    });

    expect(isStrapiMigration(migration)).toBe(true);
    expect(
      isStrapiMigration({
        up() {
          // noop
        },
      })
    ).toBe(false);
    expect(isStrapiMigration(null)).toBe(false);
    expect(() => defineMigration({} as any)).toThrow(/requires an object with an `up\(ctx\)`/);
    expect(() =>
      defineMigration({
        async up() {
          // noop
        },
        down: 'bad' as any,
      })
    ).toThrow(/expects `down` to be a function/);
  });

  it('executes schema, data, rename, raw, and rollback operations across transactions', async () => {
    const db = createInMemoryDb(tempDir);
    await db.init({ models: [] });

    const renameHandler = jest.fn(async () => {});
    db.schema.registerAttributeRenameHandler(renameHandler);

    const migrationPath = path.join(tempDir, '001-create-and-seed.js');
    await fse.writeFile(
      migrationPath,
      `
      const { defineMigration } = require(${JSON.stringify(path.resolve(__dirname, '../..'))});
      module.exports = defineMigration({
        async up({ dialect, schema, data, raw }) {
          if (dialect !== 'sqlite') {
            throw new Error('Unexpected dialect: ' + dialect);
          }

          await schema.createTable('notes', (t) => {
            t.increments();
            t.column('title', { type: 'string', nullable: false });
            t.column('body', { type: 'text', nullable: true });
            t.timestamps();
            t.index(['title'], { name: 'notes_title_idx' });
          });

          await schema.addColumn('notes', 'status', {
            type: 'string',
            nullable: false,
            defaultTo: 'draft',
          });

          await data.insertRows('notes', [
            { title: 'First', body: 'hello', status: 'draft' },
            { title: 'Second', body: 'world', status: 'published' },
          ]);

          await data.updateRows('notes', {
            where: { title: 'First' },
            set: { status: 'published' },
          });

          await data.deleteRows('notes', { title: 'Second' });

          await schema.renameColumn('notes', 'body', 'content');

          await data.applyAttributeRenames({
            'api::note.note': { body: 'content' },
          });

          await raw('SELECT 1');
        },
        async down({ schema }) {
          await schema.dropTable('notes');
        },
      });
      `
    );

    const applied = await db.migrations.providers.user.up();
    expect(applied.map((m) => m.name)).toEqual(['001-create-and-seed.js']);

    expect(await db.connection.schema.hasTable('notes')).toBe(true);
    expect(await db.connection.schema.hasColumn('notes', 'content')).toBe(true);
    expect(await db.connection.schema.hasColumn('notes', 'body')).toBe(false);

    const rows = await db.connection('notes').select('title', 'content', 'status');
    expect(rows).toEqual([{ title: 'First', content: 'hello', status: 'published' }]);
    expect(renameHandler).toHaveBeenCalledWith(expect.anything(), {
      'api::note.note': { body: 'content' },
    });

    const reverted = await db.migrations.providers.user.down({ step: 1 });
    expect(reverted.map((m) => m.name)).toEqual(['001-create-and-seed.js']);
    expect(await db.connection.schema.hasTable('notes')).toBe(false);

    await db.destroy();
  });

  it('supports multi-step rollback and coexists with legacy knex and sql migrations', async () => {
    const db = createInMemoryDb(tempDir);
    await db.init({ models: [] });

    await fse.writeFile(
      path.join(tempDir, '001-legacy-knex.js'),
      `module.exports = {
        async up(knex) {
          await knex.schema.createTable('legacy_items', (t) => {
            t.increments('id');
          });
        },
        async down(knex) {
          await knex.schema.dropTable('legacy_items');
        },
      };`
    );

    await fse.writeFile(
      path.join(tempDir, '002-strapi-migration.js'),
      `
      const { defineMigration } = require(${JSON.stringify(path.resolve(__dirname, '../..'))});
      module.exports = defineMigration({
        async up({ schema }) {
          await schema.createTable('modern_items', (t) => {
            t.increments('id');
            t.column('label', { type: 'string' });
          });
        },
        async down({ schema }) {
          await schema.dropTable('modern_items');
        },
      });
      `
    );

    const applied = await db.migrations.providers.user.up();
    expect(applied.map((m) => m.name)).toEqual(['001-legacy-knex.js', '002-strapi-migration.js']);
    expect(await db.connection.schema.hasTable('legacy_items')).toBe(true);
    expect(await db.connection.schema.hasTable('modern_items')).toBe(true);

    const reverted = await db.migrations.providers.user.down({ step: 2 });
    expect(reverted.map((m) => m.name)).toEqual(['002-strapi-migration.js', '001-legacy-knex.js']);
    expect(await db.connection.schema.hasTable('modern_items')).toBe(false);
    expect(await db.connection.schema.hasTable('legacy_items')).toBe(false);

    await db.destroy();
  });

  it('throws a clear error when reverting a migration that does not define down()', async () => {
    const db = createInMemoryDb(tempDir);
    await db.init({ models: [] });

    await fse.writeFile(
      path.join(tempDir, '001-no-down.js'),
      `
      const { defineMigration } = require(${JSON.stringify(path.resolve(__dirname, '../..'))});
      module.exports = defineMigration({
        async up({ schema }) {
          await schema.createTable('irreversible', (t) => {
            t.increments('id');
          });
        },
      });
      `
    );

    await db.migrations.providers.user.up();
    await expect(db.migrations.providers.user.down()).rejects.toThrow(
      /does not define a down\(\) handler/
    );

    await db.destroy();
  });
});
