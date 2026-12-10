import knex from 'knex';
import { createEntityManager } from '../../entity-manager';
import { createMetadata } from '../../metadata';
import { createScopeRegistry } from '../scopes';
import type { QueryBuilder } from '../query-builder';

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
      views: { type: 'integer' },
      likes: { type: 'integer' },
      viewCount: { type: 'integer' },
      related: {
        type: 'relation',
        relation: 'manyToOne',
        target: RELATED_UID,
      },
    },
  },
];

const makeDb = () => {
  const connection = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    // The sqlite pool has one connection, so a write that escapes an open transaction
    // waits for it; fail fast instead of hitting the jest timeout.
    acquireConnectionTimeout: 1000,
  });

  const metadata = createMetadata(models as any);

  const db = {
    config: { settings: {} },
    connection,
    metadata,
    unstable_scopes: createScopeRegistry(),
    getConnection: (table?: string) => (table ? connection(table) : connection),
    dialect: {
      client: 'sqlite',
      useReturning: () => false,
      transformErrors(e: Error) {
        throw e;
      },
    },
    lifecycles: {
      run: jest.fn(async () => undefined),
    },
  } as any;

  return { db, connection };
};

const setupTables = async (connection: knex.Knex) => {
  await connection.schema.createTable('relateds', (t) => {
    t.increments('id');
    t.string('title');
    t.string('locale');
    t.string('published_at');
  });
  await connection.schema.createTable('tests', (t) => {
    t.increments('id');
    t.string('name');
    t.string('locale');
    t.string('published_at');
    t.integer('views').defaultTo(10);
    t.integer('likes').defaultTo(10);
    t.integer('view_count').defaultTo(10);
  });
  await connection.schema.createTable('tests_related_lnk', (t) => {
    t.increments('id');
    t.integer('test_id');
    t.integer('related_id');
  });
  await connection('relateds').insert([
    { title: 'Category A', locale: 'en', published_at: PUBLISHED_A },
    { title: 'Category B', locale: 'fr', published_at: PUBLISHED_B },
  ]);
  await connection('tests').insert([
    { id: 1, name: 'Hugo LLORIS', locale: 'en', published_at: PUBLISHED_A },
    { id: 2, name: 'Samuel UMTITI', locale: 'fr', published_at: PUBLISHED_A },
    { id: 3, name: 'Lucas HERNANDEZ', locale: 'fr', published_at: PUBLISHED_B },
  ]);
  await connection('tests_related_lnk').insert([
    { test_id: 1, related_id: 1 },
    { test_id: 2, related_id: 2 },
    { test_id: 3, related_id: 1 },
  ]);
};

describe('relation subquery and deep sort paths', () => {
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
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    const result = await em.deleteMany(TEST_UID, params);
    expect(result.count).toBe(expectedDeleted);

    const remaining = await connection('tests').orderBy('id').pluck('name');
    expect(remaining).toEqual(expectedRemaining);

    await connection.destroy();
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
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    const result = await em.updateMany(TEST_UID, params);
    expect(result.count).toBe(expectedUpdated);

    const rows = await connection('tests').orderBy('id').select('name');
    const updatedNames = rows.filter((r) => updated.includes(r.name)).map((r) => r.name);
    const untouchedNames = rows.filter((r) => untouched.includes(r.name)).map((r) => r.name);

    expect(updatedNames.sort()).toEqual([...updated].sort());
    expect(untouchedNames.sort()).toEqual([...untouched].sort());

    await connection.destroy();
  });

  describe.each([
    ['nested relation where', { related: { title: 'Category A' } }, [0, 2]],
    ['scalar where (no subquery)', { name: 'Samuel UMTITI' }, [1]],
  ])('query builder counters: %s', (_whereLabel, where, hit) => {
    type Rows = Array<{ views: number; likes: number; view_count: number }>;

    // The tests table starts with 10 in every counter column. Only the rows the where matches change.
    const column = (change: (value: number) => number = (value) => value) =>
      [0, 1, 2].map((index) => (hit.includes(index) ? change(10) : 10));
    const shifted = (delta = 0) => column((value) => value + delta);

    const write = async (build: (create: () => QueryBuilder) => QueryBuilder) => {
      const { db, connection } = makeDb();
      await setupTables(connection);
      const em = createEntityManager(db);

      let error: unknown;
      try {
        await build(() => em.createQueryBuilder(TEST_UID).init({ where })).execute();
      } catch (e) {
        error = e;
      }

      const rows: Rows = await connection('tests')
        .orderBy('id')
        .select('views', 'likes', 'view_count');
      await connection.destroy();

      return { error, rows };
    };

    const unchanged = { views: shifted(), likes: shifted(), view_count: shifted() };
    const columnsOf = (rows: Rows) => ({
      views: rows.map((r) => r.views),
      likes: rows.map((r) => r.likes),
      view_count: rows.map((r) => r.view_count),
    });

    it.each([
      ['increment', (qb: QueryBuilder) => qb.increment('views', 2), { views: 2 }],
      ['decrement', (qb: QueryBuilder) => qb.decrement('views', 3), { views: -3 }],
      [
        'increment + decrement on different columns',
        (qb: QueryBuilder) => qb.increment('views', 1).decrement('likes', 2),
        { views: 1, likes: -2 },
      ],
      [
        'increment + decrement on the same column',
        (qb: QueryBuilder) => qb.increment('views', 2).decrement('views', 1),
        { views: 1 },
      ],
      [
        'two increments on the same column',
        (qb: QueryBuilder) => qb.increment('views', 2).increment('views', 3),
        { views: 5 },
      ],
      [
        'an attribute name and a column name for the same column',
        (qb: QueryBuilder) => qb.increment('viewCount', 4).decrement('view_count', 1),
        { view_count: 3 },
      ],
      [
        'numeric string increment',
        (qb: QueryBuilder) => qb.increment('views', '2' as unknown as number),
        { views: 2 },
      ],
      [
        'numeric string decrement',
        (qb: QueryBuilder) => qb.decrement('views', '3' as unknown as number),
        { views: -3 },
      ],
      [
        'negative numeric string',
        (qb: QueryBuilder) => qb.increment('views', '-2' as unknown as number),
        { views: -2 },
      ],
      [
        'two numeric string increments on the same column',
        (qb: QueryBuilder) =>
          qb
            .increment('views', '2' as unknown as number)
            .increment('views', '3' as unknown as number),
        { views: 5 },
      ],
      [
        'a BigInt amount',
        (qb: QueryBuilder) => qb.increment('views', BigInt(2) as unknown as number),
        { views: 2 },
      ],
      [
        'a decrement object',
        (qb: QueryBuilder) => qb.decrement({ views: 2, viewCount: 3 } as unknown as string),
        { views: -2, view_count: -3 },
      ],
      [
        'increment and decrement objects',
        (qb: QueryBuilder) =>
          qb
            .increment({ views: 5, viewCount: 1 } as unknown as string)
            .decrement({ views: 2 } as unknown as string),
        { views: 3, view_count: 1 },
      ],
      [
        'an update that lists the counter column as undefined (the update wins, as in Knex)',
        (qb: QueryBuilder) =>
          qb.update({ name: 'renamed', views: undefined }).increment('views', 2),
        {},
      ],
      [
        'a column object with a prototype',
        (qb: QueryBuilder) => qb.increment(Object.create({ views: 4 }) as unknown as string),
        { views: 4 },
      ],
    ])('applies %s', async (_label, apply, deltas: Record<string, number>) => {
      const { error, rows } = await write((create) => apply(create()));

      expect(error).toBeUndefined();
      expect(columnsOf(rows)).toEqual({
        views: shifted(deltas.views),
        likes: shifted(deltas.likes),
        view_count: shifted(deltas.view_count),
      });
    });

    it.each([
      ['views', 'views', { views: 1 }],
      ['viewCount', 'view_count', { view_count: 1 }],
    ])(
      'keeps the update value when the counter targets the same column (%s)',
      async (attribute, columnName, expected) => {
        const { error, rows } = await write((create) =>
          create()
            .update({ [attribute]: 1 })
            .increment(attribute, 2)
        );

        expect(error).toBeUndefined();
        expect(columnsOf(rows)).toEqual({
          ...unchanged,
          [columnName]: column(() => expected[columnName as keyof typeof expected]),
        });
      }
    );

    it.each([['abc'], [''], ['   '], [NaN], [Infinity], [null], [true]])(
      'rejects a non-numeric counter amount: %p',
      async (amount) => {
        const { error, rows } = await write((create) =>
          create().increment('views', amount as unknown as number)
        );

        expect((error as Error).message).toMatch('non-numeric amount');
        expect(columnsOf(rows)).toEqual(unchanged);
      }
    );

    it.each([[null], [123], [''], [['views']], [{}]])(
      'rejects an invalid counter column: %p',
      async (invalidColumn) => {
        const { error, rows } = await write((create) =>
          create().decrement(invalidColumn as unknown as string, 2)
        );

        expect((error as Error).message).toMatch(/Counter column/);
        expect(columnsOf(rows)).toEqual(unchanged);
      }
    );

    it('rejects a counter on a non-numeric attribute', async () => {
      const { error, rows } = await write((create) => create().increment('publishedAt', 1));

      expect((error as Error).message).toMatch(
        'Cannot increment or decrement the attribute "publishedAt" of type "string"'
      );
      expect(columnsOf(rows)).toEqual(unchanged);
    });
  });

  it.each([
    ['init', (qb: QueryBuilder) => qb.init({ where: { name: 'Samuel UMTITI' } })],
    ['select', (qb: QueryBuilder) => qb.where({ name: 'Samuel UMTITI' }).select('id')],
    ['count', (qb: QueryBuilder) => qb.where({ name: 'Samuel UMTITI' }).count()],
  ])('query builder applies a counter set before %s()', async (_label, afterCounter) => {
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    await afterCounter(em.createQueryBuilder(TEST_UID).increment('views', 2)).execute();

    expect(await connection('tests').orderBy('id').pluck('views')).toEqual([10, 12, 10]);

    await connection.destroy();
  });

  it('query builder ignores forUpdate and orderBy in the relation subquery', async () => {
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    const qb = em
      .createQueryBuilder(TEST_UID)
      .init({ where: { related: { title: 'Category A' } }, orderBy: { name: 'asc' } })
      .forUpdate()
      .increment('views', 1);

    expect(qb.getKnexQuery().toString()).not.toMatch(/order by/i);

    await qb.execute();
    expect(await connection('tests').orderBy('id').pluck('views')).toEqual([11, 10, 11]);

    await connection.destroy();
  });

  it.each([
    ['limit', { limit: 1 }],
    ['offset', { offset: 1 }],
  ])('query builder keeps relation-sort orderBy for a write with %s', async (_label, page) => {
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    const qb = em
      .createQueryBuilder(TEST_UID)
      .init({ where: { name: 'Hugo LLORIS' }, orderBy: { related: { title: 'asc' } }, ...page })
      .increment('views', 1);

    const sql = qb.getKnexQuery().toString();
    expect(sql).toMatch(/left join/i);
    expect(sql).toMatch(/order by/i);

    await connection.destroy();
  });

  /**
   * Compile SQL with a real Knex client. `makeDb()` is SQLite, whose compiler drops
   * `forUpdate()` and never emits `ORDER BY` on an update, so those clauses are invisible there.
   */
  const compileSql = async (client: 'pg' | 'mysql2', dialectClient: 'postgres' | 'mysql') => {
    const sqlite = makeDb();
    const connection = knex({ client });
    const db = {
      ...sqlite.db,
      connection,
      getConnection: (table?: string) => (table ? connection(table) : connection),
      dialect: {
        client: dialectClient,
        useReturning: () => dialectClient === 'postgres',
        transformErrors(error: Error) {
          throw error;
        },
      },
    } as any;

    await sqlite.connection.destroy();

    return { connection, em: createEntityManager(db) };
  };

  it('query builder does not emit FOR UPDATE in the relation subquery (pg SQL)', async () => {
    const { connection, em } = await compileSql('pg', 'postgres');

    const qb = em
      .createQueryBuilder(TEST_UID)
      .init({ where: { related: { title: 'Category A' } } })
      .forUpdate()
      .increment('views', 1);

    // Sanity check: a plain select with forUpdate does emit the clause on pg.
    expect(
      em
        .createQueryBuilder(TEST_UID)
        .init({ where: { name: 'Hugo LLORIS' } })
        .forUpdate()
        .getKnexQuery()
        .toString()
    ).toMatch(/for update/i);

    expect(qb.getKnexQuery().toString()).not.toMatch(/for update/i);

    await connection.destroy();
  });

  it('query builder keeps FOR UPDATE in the relation subquery (mysql SQL)', async () => {
    const { connection, em } = await compileSql('mysql2', 'mysql');

    const sql = em
      .createQueryBuilder(TEST_UID)
      .init({ where: { related: { title: 'Category A' } } })
      .forUpdate()
      .increment('views', 1)
      .getKnexQuery()
      .toString();

    expect(sql).toMatch(/for update/i);

    await connection.destroy();
  });

  it('query builder keeps a scalar orderBy on an unbounded MySQL write', async () => {
    const { connection, em } = await compileSql('mysql2', 'mysql');

    const sql = em
      .createQueryBuilder(TEST_UID)
      .where({ views: { $gte: 1 } })
      .orderBy({ views: 'desc' })
      .increment('views', 1)
      .getKnexQuery()
      .toString();

    expect(sql).toMatch(/order by `views` desc/i);
    expect(sql).not.toMatch(/select/i);

    await connection.destroy();
  });

  it.each([
    ['increment', (qb: QueryBuilder) => qb.increment('views', 1), 'views', [10, 10, 11]],
    [
      'update',
      (qb: QueryBuilder) => qb.update({ name: 'UPDATED' }),
      'name',
      ['Hugo LLORIS', 'Samuel UMTITI', 'UPDATED'],
    ],
    ['delete', (qb: QueryBuilder) => qb.delete(), 'name', ['Hugo LLORIS', 'Samuel UMTITI']],
  ])(
    'query builder first() keeps orderBy to pick the row for %s',
    async (_label, apply, column, expected) => {
      const { db, connection } = makeDb();
      await setupTables(connection);
      const em = createEntityManager(db);

      // Rows 1 (Hugo) and 3 (Lucas) match; name desc makes row 3 the first one.
      const qb = em
        .createQueryBuilder(TEST_UID)
        .init({ where: { related: { title: 'Category A' } }, orderBy: { name: 'desc' } })
        .first();
      await apply(qb).execute();

      expect(await connection('tests').orderBy('id').pluck(column)).toEqual(expected);

      await connection.destroy();
    }
  );

  it('clone() does not share state arrays with the original', async () => {
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    const base = em.createQueryBuilder(TEST_UID).where({ name: 'Samuel UMTITI' });
    const a = base.clone().increment('views', 1);
    base.clone().increment('views', 100).where({ name: 'Hugo LLORIS' });

    await a.execute();
    expect(await connection('tests').orderBy('id').pluck('views')).toEqual([10, 11, 10]);

    await connection.destroy();
  });

  it('clone() does not share joins with the original on a relation-filtered builder', async () => {
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    const base = em.createQueryBuilder(TEST_UID).where({ related: { title: 'Category A' } });
    const copy = base.clone().where({ name: 'Hugo LLORIS' }).increment('likes', 5);

    await base.increment('views', 1).execute();
    await copy.execute();

    const rows = await connection('tests').orderBy('id').select('views', 'likes');
    expect(rows).toEqual([
      { views: 11, likes: 15 },
      { views: 10, likes: 10 },
      { views: 11, likes: 10 },
    ]);

    await connection.destroy();
  });

  it('query builder update data + increment: nested relation where', async () => {
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    await em
      .createQueryBuilder(TEST_UID)
      .init({ where: { related: { title: 'Category A' } } })
      .update({ name: 'UPDATED' })
      .increment('views', 1)
      .execute();

    const rows = await connection('tests').orderBy('id').select('name', 'views');
    expect(rows).toEqual([
      { name: 'UPDATED', views: 11 },
      { name: 'Samuel UMTITI', views: 10 },
      { name: 'UPDATED', views: 11 },
    ]);

    await connection.destroy();
  });

  it.each([
    [
      'increment',
      (qb: QueryBuilder) => qb.increment('views', 5),
      (trx: knex.Knex.Transaction) => trx('tests').orderBy('id').pluck('views'),
      [15, 10, 15],
    ],
    [
      'update',
      (qb: QueryBuilder) => qb.update({ name: 'UPDATED' }),
      (trx: knex.Knex.Transaction) => trx('tests').orderBy('id').pluck('name'),
      ['UPDATED', 'Samuel UMTITI', 'UPDATED'],
    ],
    [
      'delete',
      (qb: QueryBuilder) => qb.delete(),
      (trx: knex.Knex.Transaction) => trx('tests').orderBy('id').pluck('name'),
      ['Samuel UMTITI'],
    ],
  ])(
    'query builder %s honours an explicit transaction',
    async (_label, apply, read, expectedInTrx) => {
      const { db, connection } = makeDb();
      await setupTables(connection);
      const em = createEntityManager(db);

      const trx = await connection.transaction();
      try {
        const qb = em
          .createQueryBuilder(TEST_UID)
          .init({ where: { related: { title: 'Category A' } } });
        await apply(qb).transacting(trx).execute();

        expect(await read(trx)).toEqual(expectedInTrx);
      } finally {
        await trx.rollback();
      }

      expect(await connection('tests').orderBy('id').select('name', 'views')).toEqual([
        { name: 'Hugo LLORIS', views: 10 },
        { name: 'Samuel UMTITI', views: 10 },
        { name: 'Lucas HERNANDEZ', views: 10 },
      ]);

      await connection.destroy();
    }
  );

  it('deep sort select uses the explicit transaction', async () => {
    const { db, connection } = makeDb();
    await setupTables(connection);
    const em = createEntityManager(db);

    const trx = await connection.transaction();
    try {
      await trx('tests').where({ id: 1 }).update({ name: 'IN TRANSACTION' });

      const deepSort = em
        .createQueryBuilder(TEST_UID)
        .select(['id', 'name'])
        .orderBy({ related: { title: 'asc' } })
        .transacting(trx);

      // The outer builder must be the transaction client. Checking this first avoids execute()
      // waiting on SQLite's single connection when the transaction was not copied over.
      expect(deepSort.getKnexQuery().client).toBe(trx.client);

      const rows = await deepSort.execute<{ name: string }[]>();

      expect(rows.map((row) => row.name)).toEqual([
        'IN TRANSACTION',
        'Lucas HERNANDEZ',
        'Samuel UMTITI',
      ]);
    } finally {
      await trx.rollback();
    }

    expect(await connection('tests').where({ id: 1 }).first('name')).toEqual({
      name: 'Hugo LLORIS',
    });

    await connection.destroy();
  });

  it('deep sort stream uses the explicit transaction', async () => {
    const { db, connection } = makeDb();

    // Destroy the pool also when an assertion fails, or a single-file jest run never exits
    try {
      await setupTables(connection);
      const em = createEntityManager(db);

      const trx = await connection.transaction();
      try {
        await trx('tests').where({ id: 1 }).update({ name: 'IN TRANSACTION' });

        const deepSort = em
          .createQueryBuilder(TEST_UID)
          .select(['id', 'name'])
          .orderBy({ related: { title: 'asc' } })
          .transacting(trx);

        // A stream that is not on the transaction would wait for SQLite's single connection
        const rows: { name: string }[] = [];
        for await (const row of deepSort.stream()) {
          rows.push(row);
        }

        // The committed row is still named Hugo LLORIS, so only the transaction's rows match
        expect(rows.map((row) => row.name)).toEqual([
          'IN TRANSACTION',
          'Lucas HERNANDEZ',
          'Samuel UMTITI',
        ]);
      } finally {
        await trx.rollback();
      }

      expect(await connection('tests').where({ id: 1 }).first('name')).toEqual({
        name: 'Hugo LLORIS',
      });
    } finally {
      await connection.destroy();
    }
  });
});
