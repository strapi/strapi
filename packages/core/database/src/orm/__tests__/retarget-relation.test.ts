/**
 * A relation retargeted to another type under the same name (as the Content-Type Builder does):
 * its link table keeps its name, its foreign key and unique index keep theirs, and their column
 * changes. Runs on Postgres and MySQL too when ORM_TEST_POSTGRES / ORM_TEST_MYSQL hold JSON
 * connection configs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../..';
import type { Model } from '../../types';

const BOOK = 'api::book.book';
const SHELF = 'api::shelf.shelf';
const CASE = 'api::case.case';

const TABLES = [
  'rr_books_shelf_lnk',
  'rr_books',
  'rr_shelves',
  'rr_cases',
  'strapi_database_schema',
];

const models = (target: string): Model[] =>
  [
    {
      uid: BOOK,
      tableName: 'rr_books',
      singularName: 'book',
      attributes: {
        id: { type: 'increments' },
        title: { type: 'string' },
        shelf: { type: 'relation', relation: 'manyToOne', target },
      },
    },
    {
      uid: SHELF,
      tableName: 'rr_shelves',
      singularName: 'shelf',
      attributes: { id: { type: 'increments' }, name: { type: 'string' } },
    },
    {
      uid: CASE,
      tableName: 'rr_cases',
      singularName: 'case',
      attributes: { id: { type: 'increments' }, name: { type: 'string' } },
    },
  ] as Model[];

describe('retargeting a relation', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-orm-retarget-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const connections: Array<[string, (engine: string) => unknown, string | undefined]> = [
    ['sqlite', (engine) => ({ filename: path.join(dir, `${engine}.db`) }), 'sqlite'],
    [
      'postgres',
      () => JSON.parse(process.env.ORM_TEST_POSTGRES ?? '{}'),
      process.env.ORM_TEST_POSTGRES,
    ],
    ['mysql', () => JSON.parse(process.env.ORM_TEST_MYSQL ?? '{}'), process.env.ORM_TEST_MYSQL],
  ];

  describe.each(connections)('on %s', (client, connection, enabled) => {
    (enabled ? test.each : test.skip.each)(['knex', 'drizzle'] as const)(
      'syncs the link table and links the new target on the %s engine',
      async (engine) => {
        const open = async (target: string) => {
          const db = new Database({
            connection: { client, connection: connection(engine), useNullAsDefault: true },
            settings: { engine, forceMigration: true, migrations: { dir: path.join(dir, 'm') } },
          } as any);
          await db.init({ models: models(target) });
          (global as any).strapi = { db };
          return db;
        };

        const reset = await open(SHELF);
        try {
          for (const table of TABLES) {
            await reset.connection.schema.dropTableIfExists(table);
          }
        } finally {
          await reset.destroy();
        }

        const before = await open(SHELF);
        await before.schema.sync();
        const shelf = await before.query(SHELF).create({ data: { name: 'top' } });
        await before.query(BOOK).create({ data: { title: 'Dune', shelf: shelf.id } });
        await before.destroy();

        const after = await open(CASE);
        try {
          await after.schema.sync();
          const bookcase = await after.query(CASE).create({ data: { name: 'oak' } });
          const book = await after.query(BOOK).create({
            data: { title: 'Emma', shelf: bookcase.id },
            populate: { shelf: true },
          });
          expect(book.shelf).toMatchObject({ name: 'oak' });

          // the link table cascades on the new target
          await after.query(CASE).delete({ where: { id: bookcase.id } });
          const reloaded = await after.query(BOOK).findOne({
            where: { id: book.id },
            populate: { shelf: true },
          });
          expect(reloaded.shelf).toBeNull();
        } finally {
          for (const table of TABLES) {
            await after.connection.schema.dropTableIfExists(table);
          }
          await after.destroy();
        }
      }
    );
  });
});
