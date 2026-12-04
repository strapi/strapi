/**
 * A sync after a migration renamed a table and a column (as the Content-Type Builder's rename
 * migrations do): the stored schema still has the old names, the database the new ones.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../..';
import type { Model } from '../../types';

const BOOK = 'api::book.book';

const model = (tableName: string, column: string): Model =>
  ({
    uid: BOOK,
    tableName,
    singularName: 'book',
    attributes: {
      id: { type: 'increments' },
      [column]: { type: 'string' },
      // read back from the database after the rename, whatever type names it reports
      rank: { type: 'float' },
      price: { type: 'decimal' },
      big: { type: 'biginteger' },
      flag: { type: 'boolean' },
      meta: { type: 'json' },
      day: { type: 'date' },
      at: { type: 'time' },
      when: { type: 'datetime' },
      body: { type: 'richtext' },
    },
  }) as Model;

describe('schema sync after a rename migration', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-orm-rename-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test.each(['knex', 'drizzle'] as const)(
    'keeps the renamed table and its rows on the %s engine',
    async (engine) => {
      const open = async (models: Model[]) => {
        const db = new Database({
          connection: {
            client: 'sqlite',
            connection: { filename: path.join(dir, `${engine}.db`) },
            useNullAsDefault: true,
          },
          settings: { engine, forceMigration: true, migrations: { dir: path.join(dir, 'm') } },
        } as any);
        await db.init({ models });
        await db.schema.sync();
        return db;
      };

      const before = await open([model('books', 'title')]);
      await before.connection('books').insert({ title: 'Dune' });
      // what the migration does, before the next sync
      await before.connection.schema.renameTable('books', 'novels');
      await before.connection.schema.alterTable('novels', (table) => {
        table.renameColumn('title', 'name');
      });
      await before.destroy();

      const after = await open([model('novels', 'name')]);
      try {
        expect(await after.connection('novels').select('name')).toEqual([{ name: 'Dune' }]);
        expect(await after.connection.schema.hasTable('books')).toBe(false);
      } finally {
        await after.destroy();
      }
    }
  );
});
