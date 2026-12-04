import os from 'node:os';

import { Database } from '../..';
import { createTestSql } from '../../__tests__/sql.test.utils';
import type { Model } from '../../types';

const TEST_UID = 'api::test.test';
const RELATED_UID = 'api::related.related';

const PUBLISHED_A = '2020-01-01T00:00:00.000Z';
const PUBLISHED_B = '2021-01-01T00:00:00.000Z';

const models = [
  {
    uid: RELATED_UID,
    singularName: 'related',
    pluralName: 'relateds',
    tableName: 'relateds',
    attributes: {
      id: { type: 'increments' },
      title: { type: 'string' },
      locale: { type: 'string' },
      // Same column name as the root model (draftAndPublish-style overlap); string avoids
      // dialect datetime binding mismatches while still exercising ambiguous-column SQL.
      publishedAt: { type: 'string' },
    },
  },
  {
    uid: TEST_UID,
    singularName: 'test',
    pluralName: 'tests',
    tableName: 'tests',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
      locale: { type: 'string' },
      publishedAt: { type: 'string' },
      related: {
        type: 'relation',
        relation: 'manyToOne',
        target: RELATED_UID,
      },
    },
  },
];

const makeDb = () => {
  const db = new Database({
    connection: { client: 'sqlite', connection: { filename: ':memory:' } },
    settings: { migrations: { dir: os.tmpdir() } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  });
  db.metadata.loadModels(models as unknown as Model[]);

  return { db };
};

const setupTables = async (db: Database) => {
  const testSql = createTestSql(db);
  await testSql.createTable('relateds', [
    'id',
    ['title', 'string'],
    ['locale', 'string'],
    ['published_at', 'string'],
  ]);
  await testSql.createTable('tests', [
    'id',
    ['name', 'string'],
    ['locale', 'string'],
    ['published_at', 'string'],
  ]);
  await testSql.createTable('tests_related_lnk', [
    'id',
    ['test_id', 'integer'],
    ['related_id', 'integer'],
  ]);
  await testSql.insert('relateds', [
    { title: 'Category A', locale: 'en', published_at: PUBLISHED_A },
    { title: 'Category B', locale: 'fr', published_at: PUBLISHED_B },
  ]);
  await testSql.insert('tests', [
    { id: 1, name: 'Hugo LLORIS', locale: 'en', published_at: PUBLISHED_A },
    { id: 2, name: 'Samuel UMTITI', locale: 'fr', published_at: PUBLISHED_A },
    { id: 3, name: 'Lucas HERNANDEZ', locale: 'fr', published_at: PUBLISHED_B },
  ]);
  await testSql.insert('tests_related_lnk', [
    { test_id: 1, related_id: 1 },
    { test_id: 2, related_id: 2 },
    { test_id: 3, related_id: 1 },
  ]);
};

const testNames = async (db: Database) =>
  // ordered by the first column: id
  (await createTestSql(db).select<{ name: string }>('tests', ['id', 'name'])).map(
    (row) => row.name
  );

describe('relation subquery path (deleteMany / updateMany)', () => {
  it.each([
    [
      'nested relation where',
      { where: { related: { title: 'Category A' } } },
      2,
      ['Samuel UMTITI'],
    ],
    ['scalar relation id', { where: { related: 1 } }, 2, ['Samuel UMTITI']],
    [
      '_q + relation where',
      { _q: 'LLORIS', where: { related: { title: 'Category A' } } },
      1,
      ['Samuel UMTITI', 'Lucas HERNANDEZ'],
    ],
    [
      'relation + overlapping locale',
      { where: { related: { title: 'Category A' }, locale: 'en' } },
      1,
      ['Samuel UMTITI', 'Lucas HERNANDEZ'],
    ],
    [
      'relation + overlapping publishedAt',
      { where: { related: { title: 'Category A' }, publishedAt: PUBLISHED_A } },
      1,
      ['Samuel UMTITI', 'Lucas HERNANDEZ'],
    ],
  ])('deleteMany: %s', async (_label, params, expectedDeleted, expectedRemaining) => {
    const { db } = makeDb();
    await setupTables(db);
    const em = db.entityManager;

    const result = await em.deleteMany(TEST_UID, params);
    expect(result.count).toBe(expectedDeleted);

    const remaining = await testNames(db);
    expect(remaining).toEqual(expectedRemaining);

    await db.destroy();
  });

  it.each([
    [
      'nested relation where',
      { where: { related: { title: 'Category A' } }, data: { name: 'UPDATED A' } },
      2,
      { updated: ['UPDATED A', 'UPDATED A'], untouched: ['Samuel UMTITI'] },
    ],
    [
      'scalar relation in $and',
      {
        where: { $and: [{ related: 1 }, { name: 'Hugo LLORIS' }] },
        data: { name: 'UPDATED HUGO' },
      },
      1,
      { updated: ['UPDATED HUGO'], untouched: ['Samuel UMTITI', 'Lucas HERNANDEZ'] },
    ],
    [
      'relation + overlapping locale',
      {
        where: { related: { title: 'Category A' }, locale: 'en' },
        data: { name: 'UPDATED LOCALE' },
      },
      1,
      { updated: ['UPDATED LOCALE'], untouched: ['Samuel UMTITI', 'Lucas HERNANDEZ'] },
    ],
    [
      'relation + overlapping publishedAt',
      {
        where: { related: { title: 'Category A' }, publishedAt: PUBLISHED_A },
        data: { name: 'UPDATED PUBLISHED' },
      },
      1,
      { updated: ['UPDATED PUBLISHED'], untouched: ['Samuel UMTITI', 'Lucas HERNANDEZ'] },
    ],
    [
      '_q + relation where',
      {
        _q: 'LLORIS',
        where: { related: { title: 'Category A' } },
        data: { name: 'UPDATED Q' },
      },
      1,
      { updated: ['UPDATED Q'], untouched: ['Samuel UMTITI', 'Lucas HERNANDEZ'] },
    ],
    [
      'filters + relation where',
      {
        where: { related: { title: 'Category A' } },
        filters: { name: 'Hugo LLORIS' },
        data: { name: 'UPDATED FILTER' },
      },
      1,
      { updated: ['UPDATED FILTER'], untouched: ['Samuel UMTITI', 'Lucas HERNANDEZ'] },
    ],
  ])('updateMany: %s', async (_label, params, expectedUpdated, { updated, untouched }) => {
    const { db } = makeDb();
    await setupTables(db);
    const em = db.entityManager;

    const result = await em.updateMany(TEST_UID, params);
    expect(result.count).toBe(expectedUpdated);

    const names = await testNames(db);
    const updatedNames = names.filter((name) => updated.includes(name));
    const untouchedNames = names.filter((name) => untouched.includes(name));

    expect(updatedNames.sort()).toEqual([...updated].sort());
    expect(untouchedNames.sort()).toEqual([...untouched].sort());

    await db.destroy();
  });
});
