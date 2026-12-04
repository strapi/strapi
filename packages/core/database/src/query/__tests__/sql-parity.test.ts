import os from 'node:os';

import { Database } from '../..';
import { metadataToSchema } from '../../schema/schema';
import { createTestSql } from '../../__tests__/sql.test.utils';
import type { Model } from '../../types';

// A change to these snapshots is a change to the SQL that Strapi sends to the database

const ARTICLE_UID = 'api::article.article';
const CATEGORY_UID = 'api::category.category';
const TAG_UID = 'api::tag.tag';

const models = [
  {
    uid: CATEGORY_UID,
    singularName: 'category',
    pluralName: 'categories',
    tableName: 'categories',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
    },
  },
  {
    uid: TAG_UID,
    singularName: 'tag',
    pluralName: 'tags',
    tableName: 'tags',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
    },
  },
  {
    uid: ARTICLE_UID,
    singularName: 'article',
    pluralName: 'articles',
    tableName: 'articles',
    attributes: {
      id: { type: 'increments' },
      title: { type: 'string' },
      category: { type: 'relation', relation: 'manyToOne', target: CATEGORY_UID },
      tags: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
      targets: { type: 'relation', relation: 'morphToMany' },
    },
  },
];

type Statement = { sql: string; bindings: unknown[] };

/** The connection logs each statement as `<sql> <JSON bindings>` */
const parseStatement = (message: string): Statement => {
  for (let at = message.lastIndexOf(' ['); at >= 0; at = message.lastIndexOf(' [', at - 1)) {
    try {
      return { sql: message.slice(0, at), bindings: JSON.parse(message.slice(at + 1)) };
    } catch {
      // the bindings start at an earlier ` [`
    }
  }
  return { sql: message, bindings: [] };
};

/** A real SQLite database whose statements are recorded in `statements` */
const setup = async (statements: Statement[]) => {
  const db = new Database({
    connection: { client: 'sqlite', connection: { filename: ':memory:' }, debug: true },
    settings: { migrations: { dir: os.tmpdir() } },
    logger: {
      info() {},
      warn() {},
      error() {},
      debug(message) {
        statements.push(parseStatement(String(message)));
      },
    },
  });

  // Model requires the morph joinTable, which loadModels adds
  db.metadata.loadModels(models as unknown as Model[]);
  const testSql = createTestSql(db);

  // Columns only: indexes and foreign keys do not change the SQL that queries build
  for (const table of metadataToSchema(db.metadata).tables) {
    await testSql.createTable(table.name, table.columns);
  }

  await testSql.insert('categories', [{ name: 'News' }, { name: 'Sport' }]);
  await testSql.insert('tags', [{ name: 'red' }, { name: 'blue' }]);
  await testSql.insert('articles', [{ title: 'A1' }, { title: 'A2' }, { title: 'A3' }]);
  await testSql.insert('articles_category_lnk', [
    { article_id: 1, category_id: 1 },
    { article_id: 2, category_id: 2 },
    { article_id: 3, category_id: 1 },
  ]);
  await testSql.insert('articles_tags_lnk', [
    { article_id: 1, tag_id: 1, tag_ord: 1 },
    { article_id: 1, tag_id: 2, tag_ord: 2 },
    { article_id: 2, tag_id: 2, tag_ord: 1 },
  ]);
  await testSql.insert('articles_targets_mph', [
    { article_id: 1, targets_id: 1, targets_type: CATEGORY_UID, field: 'targets', order: 1 },
    { article_id: 1, targets_id: 2, targets_type: TAG_UID, field: 'targets', order: 2 },
  ]);

  return db;
};

describe('SQL parity snapshot', () => {
  let db: Database;
  let em: Database['entityManager'];
  let statements: Statement[];

  beforeEach(async () => {
    statements = [];
    db = await setup(statements);
    em = db.entityManager;
    // Populate runs extra queries at execute time that toSQL() does not show: record them all
    statements.length = 0;
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('select with a relation filter', async () => {
    await em.findMany(ARTICLE_UID, { where: { category: { name: 'News' } } });
    expect(statements).toMatchSnapshot();
  });

  it('count with a relation filter', async () => {
    await em.count(ARTICLE_UID, { where: { tags: { name: 'blue' } } });
    expect(statements).toMatchSnapshot();
  });

  it('update with a relation filter', async () => {
    await em.updateMany(ARTICLE_UID, {
      where: { category: { name: 'News' } },
      data: { title: 'updated' },
    });
    expect(statements).toMatchSnapshot();
  });

  it('delete with a relation filter', async () => {
    await em.deleteMany(ARTICLE_UID, { where: { tags: { name: 'red' } } });
    expect(statements).toMatchSnapshot();
  });

  it('select with a deep sort on a relation field', async () => {
    await em.findMany(ARTICLE_UID, { orderBy: { category: { name: 'desc' } } });
    expect(statements).toMatchSnapshot();
  });

  it.each(['category', 'tags', 'targets'])('select with populate of %s', async (relation) => {
    await em.findMany(ARTICLE_UID, { populate: [relation] });
    expect(statements).toMatchSnapshot();
  });

  it('stream of a select', async () => {
    // Two rows fit in the first batch, so the stream runs one batch only
    await em
      .createQueryBuilder(ARTICLE_UID)
      .select('*')
      .where({ category: { name: 'News' } })
      .populate(['category'])
      .stream()
      .toArray();
    expect(statements).toMatchSnapshot();
  });
});
