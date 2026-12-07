/**
 * `db.drizzle()` and `db.table()` run the same Drizzle queries on both engines, in the current
 * transaction. Runs on Postgres and MySQL too when ORM_TEST_POSTGRES / ORM_TEST_MYSQL hold JSON
 * connection configs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database, drizzleOrm } from '../..';
import type { Model } from '../../types';

const { and, asc, eq, inArray, sql } = drizzleOrm;

const BOOK = 'api::book.book';
const SHELF = 'api::shelf.shelf';

const TABLES = ['da_books_shelf_lnk', 'da_books', 'da_shelves', 'strapi_database_schema'];

const models: Model[] = [
  {
    uid: BOOK,
    tableName: 'da_books',
    singularName: 'book',
    attributes: {
      id: { type: 'increments' },
      title: { type: 'string' },
      pages: { type: 'integer' },
      published: { type: 'boolean' },
      releasedOn: { type: 'date' },
      updatedAt: { type: 'datetime' },
      shelf: { type: 'relation', relation: 'manyToOne', target: SHELF, inversedBy: 'books' },
    },
  },
  {
    uid: SHELF,
    tableName: 'da_shelves',
    singularName: 'shelf',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
      books: { type: 'relation', relation: 'oneToMany', target: BOOK, mappedBy: 'shelf' },
    },
  },
] as unknown as Model[];

/** The same calls on either engine; returns what they read */
const scenario = async (db: Database) => {
  const seen: unknown[] = [];
  const books = db.table('da_books') as any;
  const link = db.table('da_books_shelf_lnk') as any;

  const shelf = await db.query(SHELF).create({ data: { name: 'top' } });
  const created = [];
  for (const [index, title] of ['Dune', 'Emma', 'Ulysses'].entries()) {
    created.push(
      await db.query(BOOK).create({
        data: {
          title,
          pages: 100 * (index + 1),
          published: index !== 1,
          releasedOn: `2020-01-0${index + 1}`,
          updatedAt: new Date(Date.UTC(2021, 0, index + 1)),
          shelf: shelf.id,
        },
      })
    );
  }
  const ids = created.map((book) => book.id);

  // a select reads the columns with their types
  seen.push(
    await db
      .drizzle()
      .select({
        title: books.title,
        pages: books.pages,
        published: books.published,
        releasedOn: books.released_on,
      })
      .from(books)
      .orderBy(asc(books.id))
  );

  // a join through the link table
  seen.push(
    await db
      .drizzle()
      .select({ title: books.title })
      .from(link)
      .innerJoin(books, eq(books.id, link.book_id))
      .where(eq(link.shelf_id, shelf.id))
      .orderBy(asc(books.title))
  );

  // updates with a raw expression, and deletes
  await db
    .drizzle()
    .update(books)
    .set({ pages: sql`${books.pages} + 1` })
    .where(inArray(books.id, ids.slice(0, 2)));
  await db
    .drizzle()
    .delete(link)
    .where(and(eq(link.shelf_id, shelf.id), eq(link.book_id, ids[2])));
  seen.push(await db.query(BOOK).findMany({ select: ['pages'], orderBy: 'id' }));
  seen.push(await db.query(BOOK).count({ where: { shelf: { id: shelf.id } } }));

  // an insert into a link table
  await db.drizzle().insert(link).values({ book_id: ids[2], shelf_id: shelf.id, book_ord: 1 });
  seen.push(await db.query(BOOK).count({ where: { shelf: { id: shelf.id } } }));

  // raw SQL
  const [row] = await db
    .drizzle()
    .select({ total: sql<number>`count(*)`.mapWith(Number) })
    .from(books);
  seen.push(row);

  // a Drizzle subquery as a filter value of the query builder
  const longBooks = db
    .drizzle()
    .select({ id: books.id })
    .from(books)
    .where(sql`${books.pages} > ${150}`);
  seen.push(
    await db.query(BOOK).findMany({
      select: ['title'],
      where: { id: { $in: longBooks } },
      orderBy: 'id',
    })
  );
  seen.push(
    await db.query(BOOK).findMany({
      select: ['title'],
      where: {
        id: { $notIn: sql`select ${books.id} from ${books} where ${books.title} = ${'Dune'}` },
      },
      orderBy: 'id',
    })
  );

  // rows of a raw query, table existence, inserts in batches
  seen.push(await db.rows(sql`select ${books.title} as title from ${books} order by ${books.id}`));
  seen.push([await db.hasTable('da_books'), await db.hasTable('da_missing')]);
  await db.insertInBatches(
    'da_shelves',
    Array.from({ length: 1200 }, (_, index) => ({ name: `bulk ${index}` }))
  );
  seen.push(await db.query(SHELF).count());

  // writes made with db.drizzle() roll back with the transaction
  await expect(
    db.transaction(async () => {
      await db.drizzle().delete(books);
      expect(await db.query(BOOK).count()).toBe(0);
      throw new Error('rollback');
    })
  ).rejects.toThrow('rollback');
  seen.push(await db.query(BOOK).count());

  // a lifted transaction, passed explicitly
  const trx = await db.transaction();
  await db.drizzle(trx).update(books).set({ title: 'Lifted' }).where(eq(books.id, ids[0]));
  await trx.rollback();
  seen.push(await db.query(BOOK).findOne({ select: ['title'], where: { id: ids[0] } }));

  // a savepoint undoes only its own writes
  await db.transaction(async () => {
    await db.drizzle().update(books).set({ title: 'Kept' }).where(eq(books.id, ids[0]));
    await expect(
      db.savepoint(async () => {
        await db.drizzle().update(books).set({ title: 'Undone' }).where(eq(books.id, ids[1]));
        throw new Error('savepoint');
      })
    ).rejects.toThrow('savepoint');
  });
  seen.push(await db.query(BOOK).findMany({ select: ['title'], orderBy: 'id' }));

  // queries in a transaction are announced on the root connection
  const announced: string[] = [];
  const onQuery = (query: { sql: string }) => announced.push(query.sql);
  db.connection.on('query', onQuery);
  await db.transaction(async () => {
    await db.drizzle().select({ id: books.id }).from(books).where(eq(books.title, 'Kept'));
  });
  db.connection.removeListener('query', onQuery);
  seen.push(announced.some((statement) => /select .*"?`?id`?"? from/i.test(statement)));

  return seen;
};

describe('db.drizzle()', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-orm-drizzle-access-'));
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
    (enabled ? test : test.skip)('runs the same queries on both engines', async () => {
      const run = async (engine: 'knex' | 'drizzle') => {
        const db = new Database({
          connection: { client, connection: connection(engine), useNullAsDefault: true },
          settings: { engine, forceMigration: true, migrations: { dir: path.join(dir, 'm') } },
        } as any);
        await db.init({ models });
        (global as any).strapi = { db };
        try {
          for (const table of TABLES) {
            await db.connection.schema.dropTableIfExists(table);
          }
          await db.schema.sync();
          return await scenario(db);
        } finally {
          for (const table of TABLES) {
            await db.connection.schema.dropTableIfExists(table);
          }
          await db.destroy();
        }
      };

      const expected = await run('knex');
      const actual = await run('drizzle');

      expect(actual).toEqual(expected);
      // raw column values: SQLite stores booleans as 0 and 1
      const firstRead = (expected[0] as any[]).map((row) => ({
        ...row,
        published: Boolean(row.published),
      }));
      expect(firstRead).toEqual([
        { title: 'Dune', pages: 100, published: true, releasedOn: '2020-01-01' },
        { title: 'Emma', pages: 200, published: false, releasedOn: '2020-01-02' },
        { title: 'Ulysses', pages: 300, published: true, releasedOn: '2020-01-03' },
      ]);
      expect(expected.at(-2)).toEqual([{ title: 'Kept' }, { title: 'Emma' }, { title: 'Ulysses' }]);
      expect(expected.at(-1)).toBe(true);
    });
  });
});
