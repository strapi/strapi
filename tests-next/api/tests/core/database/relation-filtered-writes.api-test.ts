import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  databaseFromEnv,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../helpers';

// The query builder is the internal API this file is about, so it runs in the server through the
// script in server/relation-filtered-writes.js.
const ARTICLE_UID: UID.ContentType = 'api::rfw-article.rfw-article';
const CATEGORY_UID: UID.ContentType = 'api::rfw-category.rfw-category';
const SLOT_UID: UID.ContentType = 'api::rfw-slot.rfw-slot';

const isMysql = databaseFromEnv().client === 'mysql';

const inCategoryA = { category: { name: 'A' } };

type Row = Record<string, any>;
type Chain = Array<[string, ...unknown[]]>;

describe('relation-filtered query builder writes', () => {
  let ctx: TestApp;

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'relation-filtered-writes', action, args);

  const readArticles = () =>
    queryDb<Row[]>(ctx.server, ARTICLE_UID, 'findMany', {
      select: ['title', 'views', 'likes'],
      orderBy: { title: 'asc' },
    });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'db-relation-filtered-writes',
      scaffold(app) {
        scaffoldContentType(app, {
          displayName: 'rfw-category',
          singularName: 'rfw-category',
          pluralName: 'rfw-categories',
          attributes: { name: { type: 'string' } },
        });
        scaffoldContentType(app, {
          displayName: 'rfw-article',
          singularName: 'rfw-article',
          pluralName: 'rfw-articles',
          // The virtual `status` sort needs publishedAt and documentId
          draftAndPublish: true,
          attributes: {
            title: { type: 'string' },
            views: { type: 'integer' },
            likes: { type: 'integer' },
            viewCount: { type: 'integer' },
            category: { type: 'relation', relation: 'manyToOne', target: CATEGORY_UID },
          },
        });
        scaffoldContentType(app, {
          displayName: 'rfw-slot',
          singularName: 'rfw-slot',
          pluralName: 'rfw-slots',
          attributes: { position: { type: 'integer' } },
        });
        scaffoldServerScript(app, path.join(__dirname, 'server/relation-filtered-writes.js'));
      },
    });
  });

  afterAll(stopAllServers);

  beforeEach(async () => {
    await queryDb(ctx.server, ARTICLE_UID, 'deleteMany', { where: {} });
    await queryDb(ctx.server, CATEGORY_UID, 'deleteMany', { where: {} });
    await queryDb(ctx.server, SLOT_UID, 'deleteMany', { where: {} });

    const a = await queryDb<Row>(ctx.server, CATEGORY_UID, 'create', { data: { name: 'A' } });
    const b = await queryDb<Row>(ctx.server, CATEGORY_UID, 'create', { data: { name: 'B' } });

    for (const [title, category] of [
      ['a1', a.id],
      ['a2', a.id],
      ['b1', b.id],
    ]) {
      await queryDb(ctx.server, ARTICLE_UID, 'create', {
        data: { title, views: 10, likes: 10, viewCount: 0, category },
      });
    }
  });

  test('increment and decrement only the matching rows', async () => {
    await run('write', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA },
      chain: [
        ['increment', 'views', 2],
        ['decrement', 'likes', 3],
      ],
    });

    expect(await readArticles()).toEqual([
      { title: 'a1', views: 12, likes: 7 },
      { title: 'a2', views: 12, likes: 7 },
      { title: 'b1', views: 10, likes: 10 },
    ]);
  });

  test('sums counters on the same column', async () => {
    await run('write', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA },
      chain: [
        ['increment', 'views', 2],
        ['decrement', 'views', 1],
      ],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual([11, 11, 10]);
  });

  test('maps attribute names to column names for counters', async () => {
    await run('write', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA },
      chain: [
        ['increment', 'viewCount', 4],
        ['decrement', 'viewCount', 1],
      ],
    });

    const rows = await queryDb<Row[]>(ctx.server, ARTICLE_UID, 'findMany', {
      select: ['title', 'viewCount'],
      orderBy: { title: 'asc' },
    });

    expect(rows.map((row) => row.viewCount)).toEqual([3, 3, 0]);
  });

  test('increment with forUpdate() and an unbounded orderBy runs', async () => {
    await run('writeInTransaction', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA, orderBy: { title: 'desc' } },
      chain: [['forUpdate'], ['increment', 'views', 1]],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual([11, 11, 10]);
  });

  // MySQL applies UPDATE ... ORDER BY. Descending order is what lets a unique column
  // shift without a duplicate-key error. Postgres and SQLite never emit that clause.
  test.skipIf(!isMysql)('keeps ORDER BY on an unbounded MySQL increment', async () => {
    for (const position of [1, 2, 3]) {
      await queryDb(ctx.server, SLOT_UID, 'create', { data: { position } });
    }

    // Without a unique index the shift succeeds in any row order, and the test proves nothing
    await run('addUniqueIndex', { uid: SLOT_UID, column: 'position' });

    await run('write', {
      uid: SLOT_UID,
      init: { where: { position: { $gte: 1 } }, orderBy: { position: 'desc' } },
      chain: [['increment', 'position', 1]],
    });

    const positions = await queryDb<Row[]>(ctx.server, SLOT_UID, 'findMany', {
      select: ['position'],
      orderBy: { position: 'asc' },
    });

    expect(positions.map((row) => row.position)).toEqual([2, 3, 4]);
  });

  test.each<[string, Record<string, unknown>, number[]]>([
    ['title desc', { title: 'desc' }, [10, 11, 10]],
    ['title asc', { title: 'asc' }, [11, 10, 10]],
    ['id desc', { id: 'desc' }, [10, 11, 10]],
  ])('first() ordered by %s writes only the row it picks', async (_label, orderBy, views) => {
    await run('write', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA, orderBy },
      chain: [['first'], ['increment', 'views', 1]],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual(views);
  });

  test.each<[string, Record<string, unknown>, number[]]>([
    ['limit 1', { limit: 1 }, [10, 11, 10]],
    ['offset 1, limit 1', { offset: 1, limit: 1 }, [11, 10, 10]],
  ])('title desc with %s writes only the rows it picks', async (_label, page, views) => {
    await run('write', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA, orderBy: { title: 'desc' }, ...page },
      chain: [['increment', 'views', 1]],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual(views);
  });

  test.each<[string, Chain, number[]]>([
    ['first()', [['first']], [10, 10, 11]],
    ['limit 1', [['limit', 1]], [10, 10, 11]],
    ['offset 1', [['offset', 1]], [11, 11, 10]],
  ])('category name desc with %s writes only the rows it picks', async (_label, page, views) => {
    await run('write', {
      uid: ARTICLE_UID,
      init: {
        where: { category: { name: { $in: ['A', 'B'] } } },
        orderBy: { category: { name: 'desc' } },
      },
      chain: [...page, ['increment', 'views', 1]],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual(views);
  });

  test('a relation sort followed by id writes the row the sort picks', async () => {
    await run('write', {
      uid: ARTICLE_UID,
      init: {
        where: { category: { name: { $in: ['A', 'B'] } } },
        orderBy: [{ category: { name: 'asc' } }, { id: 'desc' }],
      },
      chain: [['first'], ['increment', 'views', 1]],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual([10, 11, 10]);
  });

  test('limit -1 writes every row of a relation-filtered write', async () => {
    await run('write', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA, orderBy: { title: 'asc' }, limit: -1 },
      chain: [['increment', 'views', 1]],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual([11, 11, 10]);
  });

  test('limit -1 writes every row of a write without a relation filter', async () => {
    await run('write', {
      uid: ARTICLE_UID,
      init: { where: { title: { $startsWith: 'a' } }, orderBy: { title: 'asc' }, limit: -1 },
      chain: [['increment', 'views', 1]],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual([11, 11, 10]);
  });

  test('an unbounded write sorted by status and a relation writes every row', async () => {
    await run('write', {
      uid: ARTICLE_UID,
      init: {
        where: { title: { $startsWith: 'a' } },
        orderBy: { status: 'asc', category: { name: 'asc' } },
      },
      chain: [['increment', 'views', 1]],
    });

    expect((await readArticles()).map((row) => row.views)).toEqual([11, 11, 10]);
  });

  test.each<[string, Record<string, unknown> | Array<Record<string, unknown>>]>([
    ['status once', { status: 'asc' }],
    ['status twice', [{ status: 'asc' }, { status: 'desc' }]],
    ['status and a relation', [{ status: 'asc' }, { category: { name: 'asc' } }]],
  ])('first() sorted by %s writes one row', async (_label, orderBy) => {
    await run('write', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA, orderBy },
      chain: [['first'], ['increment', 'views', 1]],
    });

    const views = (await readArticles()).map((row) => row.views);
    expect(views.reduce((sum, value) => sum + value, 0)).toBe(31);
  });

  test('rows that tie on the sort are written lowest id first', async () => {
    // The three articles tie on likes. Without a tie-breaker the database picks the row.
    for (const [limit, expected] of [
      [1, [11, 10, 10]],
      [2, [11, 11, 10]],
    ] as const) {
      await queryDb(ctx.server, ARTICLE_UID, 'updateMany', {
        where: {},
        data: { views: 10 },
      });

      await run('write', {
        uid: ARTICLE_UID,
        init: {
          where: { category: { name: { $in: ['A', 'B'] } } },
          orderBy: { likes: 'desc' },
          limit,
        },
        chain: [['increment', 'views', 1]],
      });

      expect((await readArticles()).map((row) => row.views)).toEqual(expected);
    }
  });

  // Category A is renamed to Z inside the transaction, so the rows sort by b1 first only if the
  // deep-sort query runs on the transaction. On SQLite a query on a pool connection waits for the
  // connection that the transaction holds and times out.
  test.each(['execute', 'stream'])(
    'a deep-sorted select with an explicit transaction reads it (%s)',
    async (mode) => {
      const titles = await run<string[]>('deepSortInTransaction', {
        articleUid: ARTICLE_UID,
        categoryUid: CATEGORY_UID,
        mode,
      });

      expect(titles).toEqual(['b1', 'a1', 'a2']);
    }
  );

  test.each<[string, Chain, Row[]]>([
    [
      'increment',
      [['increment', 'views', 5]],
      [
        { title: 'a1', views: 15 },
        { title: 'a2', views: 15 },
        { title: 'b1', views: 10 },
      ],
    ],
    [
      'update',
      [['update', { title: 'changed' }]],
      [
        { title: 'b1', views: 10 },
        { title: 'changed', views: 10 },
        { title: 'changed', views: 10 },
      ],
    ],
    ['delete', [['delete']], [{ title: 'b1', views: 10 }]],
  ])('%s rolls back with an explicit transaction', async (_label, chain, inTransaction) => {
    const seen = await run('writeAndRollback', {
      uid: ARTICLE_UID,
      init: { where: inCategoryA },
      chain,
    });

    expect(seen).toEqual(inTransaction);

    expect(await readArticles()).toEqual([
      { title: 'a1', views: 10, likes: 10 },
      { title: 'a2', views: 10, likes: 10 },
      { title: 'b1', views: 10, likes: 10 },
    ]);
  });
});
