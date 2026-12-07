/**
 * Engine parity: the same entity manager calls on a Knex database and on a Drizzle one (two
 * SQLite files) must return the same results, relation order included.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import _ from 'lodash';

import { Database } from '../..';
import type { Model } from '../../types';

const ARTICLE = 'api::article.article';
const AUTHOR = 'api::author.author';
const TAG = 'api::tag.tag';

const base = (uid: string, tableName: string, attributes: Record<string, unknown>): Model =>
  ({
    uid,
    tableName,
    singularName: uid.split('.').pop()!,
    attributes: { id: { type: 'increments' }, ...attributes },
  }) as Model;

const models: Model[] = [
  base(ARTICLE, 'articles', {
    title: { type: 'string' },
    views: { type: 'integer' },
    author: { type: 'relation', relation: 'manyToOne', target: AUTHOR, inversedBy: 'articles' },
    editor: {
      type: 'relation',
      relation: 'manyToOne',
      target: AUTHOR,
      useJoinTable: false,
      joinColumn: { name: 'editor_id', referencedColumn: 'id' },
    },
    tags: { type: 'relation', relation: 'manyToMany', target: TAG, inversedBy: 'articles' },
  }),
  base(AUTHOR, 'authors', {
    name: { type: 'string' },
    articles: { type: 'relation', relation: 'oneToMany', target: ARTICLE, mappedBy: 'author' },
  }),
  base(TAG, 'tags', {
    name: { type: 'string' },
    articles: { type: 'relation', relation: 'manyToMany', target: ARTICLE, mappedBy: 'tags' },
  }),
];

/** A scenario written against the entity manager, returning what it observed */
const scenario = async (db: Database) => {
  // the entity manager opens its transactions on the global strapi instance
  (global as any).strapi = { db };
  const seen: unknown[] = [];
  const q = (uid: string) => db.query(uid);
  const populate = { author: true, tags: true };

  const ann = await q(AUTHOR).create({ data: { name: 'Ann' } });
  const bob = await q(AUTHOR).create({ data: { name: 'Bob' } });
  const tags = [];
  for (const name of ['a', 'b', 'c', 'd']) {
    tags.push(await q(TAG).create({ data: { name } }));
  }
  const [a, b, c, d] = tags.map((tag) => tag.id);

  const first = await q(ARTICLE).create({
    data: { title: 'First', views: 1, author: ann.id, editor: bob.id, tags: [c, a] },
    populate,
  });
  seen.push(first);

  const second = await q(ARTICLE).create({
    data: {
      title: 'Second',
      views: 2,
      author: { connect: [{ id: ann.id }] },
      tags: { connect: [{ id: b }, { id: d, position: { before: b } }] },
    },
    populate,
  });
  seen.push(second);

  seen.push(
    await q(ARTICLE).update({
      where: { id: first.id },
      data: {
        views: 3,
        author: { connect: [{ id: bob.id }] },
        tags: { connect: [{ id: d, position: { start: true } }], disconnect: [{ id: c }] },
      },
      populate,
    })
  );

  seen.push(
    await q(ARTICLE).update({
      where: { id: second.id },
      data: { tags: { set: [{ id: a }, { id: c }] } },
      populate,
    })
  );

  seen.push(await q(AUTHOR).findMany({ populate: { articles: true }, orderBy: 'id' }));
  seen.push(await q(TAG).findMany({ populate: { articles: true }, orderBy: 'id' }));
  seen.push(await q(ARTICLE).count({ where: { tags: { name: 'a' } } }));
  // a relation through a join column also selects the referenced column
  seen.push(
    await q(ARTICLE).findMany({ populate: { editor: { select: ['name'] } }, orderBy: 'id' })
  );
  // `*` next to other columns selects every column
  seen.push(await q(ARTICLE).findMany({ select: ['*', 'id'], orderBy: 'id' }));
  seen.push(await q(ARTICLE).findPage({ page: 1, pageSize: 1, orderBy: { title: 'desc' } }));

  seen.push(await q(ARTICLE).updateMany({ where: { views: { $lt: 3 } }, data: { views: 9 } }));

  // a transaction that rolls back leaves nothing behind
  await expect(
    db.transaction(async () => {
      await q(TAG).create({ data: { name: 'rolled back' } });
      throw new Error('rollback');
    })
  ).rejects.toThrow('rollback');

  // a savepoint undoes only its own writes
  await db.transaction(async () => {
    await q(TAG).create({ data: { name: 'kept' } });
    await expect(
      db.savepoint(async () => {
        await q(TAG).create({ data: { name: 'undone' } });
        throw new Error('savepoint');
      })
    ).rejects.toThrow('savepoint');
  });

  // Knex code written for the Knex engine joins the transaction it is given
  await db.transaction(async ({ trx }) => {
    await trx('tags').insert({ name: 'knex kept' });
    await q(TAG).create({ data: { name: 'query kept' } });
  });
  await expect(
    db.transaction(async ({ trx }) => {
      await trx('tags').insert({ name: 'knex dropped' });
      expect(await q(TAG).count({ where: { name: 'knex dropped' } })).toBe(1);
      throw new Error('rollback');
    })
  ).rejects.toThrow('rollback');
  seen.push(await db.connection('tags').select('name').orderBy('id'));

  // `join()` as the content manager uses it: the tags related to an article, as a subquery
  const sub = db.queryBuilder(ARTICLE);
  const alias = sub.getAlias();
  const related = sub
    .where({ id: first.id, [`${alias}.id`]: { $notNull: true } })
    .join({ alias, targetField: 'tags' })
    .select(`${alias}.id`)
    .getKnexQuery();
  seen.push(await q(TAG).findMany({ where: { id: { $notIn: related } }, orderBy: 'id' }));

  // `join()` as the upload folders use it: a select with a column of the joined table
  const qb = db.queryBuilder(ARTICLE);
  const link = (db.metadata.get(ARTICLE).attributes.tags as any).joinTable;
  const linkAlias = qb.getAlias();
  const rows = (await qb
    .select(['id', 'title', `${linkAlias}.${link.inverseJoinColumn.name} as tag`])
    .join({
      alias: linkAlias,
      referencedTable: link.name,
      referencedColumn: link.joinColumn.name,
      rootColumn: link.joinColumn.referencedColumn,
      rootTable: qb.alias,
    })
    .execute({ mapResults: false })) as Array<{ id: number; tag: number }>;
  seen.push(_.sortBy(rows, ['id', 'tag']));

  // a grouped count with a raw select, as content releases count them by status
  const grouped = db.queryBuilder(ARTICLE);
  const counts = (await grouped
    .select(['views', grouped.raw('count(*) AS count')])
    .groupBy('views')
    .execute({ mapResults: false })) as Array<{ views: number; count: number | string }>;
  seen.push(_.sortBy(counts, 'views').map(({ views, count }) => [views, Number(count)]));

  // `ref()` compares two columns of the same row
  const refQb = db.queryBuilder(ARTICLE);
  seen.push(
    await refQb
      .select('id')
      .where({ views: { $gte: refQb.ref('id') } })
      .orderBy('id')
      .execute({ mapResults: false })
  );

  seen.push(await q(ARTICLE).delete({ where: { id: second.id }, populate }));
  seen.push(await q(TAG).deleteMany({ where: { name: { $in: ['c'] } } }));
  seen.push(await q(ARTICLE).findMany({ populate, orderBy: 'id' }));
  seen.push(await q(TAG).findMany({ orderBy: 'id' }));

  // without params, as the API tests clean up a model
  seen.push(await q(TAG).deleteMany());
  seen.push(await q(TAG).count());

  return seen;
};

const openDatabase = async (dir: string, engine: 'knex' | 'drizzle') => {
  const db = new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: path.join(dir, `${engine}.db`) },
      useNullAsDefault: true,
    },
    settings: { engine, migrations: { dir: path.join(dir, 'migrations') } },
  } as any);
  await db.init({ models });
  await db.schema.sync();
  return db;
};

describe('Drizzle engine', () => {
  let dir: string;
  const dbs: Database[] = [];

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-orm-engine-'));
  });

  afterAll(async () => {
    await Promise.all(dbs.map((db) => db.destroy()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('runs the entity manager like the Knex engine', async () => {
    const knexDb = await openDatabase(dir, 'knex');
    const drizzleDb = await openDatabase(dir, 'drizzle');
    dbs.push(knexDb, drizzleDb);

    expect(drizzleDb.orm).toBeDefined();
    expect(knexDb.orm).toBeUndefined();

    const expected = await scenario(knexDb);
    const actual = await scenario(drizzleDb);

    expect(actual).toEqual(expected);
  });
});
