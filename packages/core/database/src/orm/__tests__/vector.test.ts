/**
 * Vector attributes: stored on both engines, searched (`$near`, `$nearest`) on the Drizzle one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { Database } from '../..';
import VectorField, { toVector } from '../../fields/vector';
import {
  cosineDistance,
  innerProduct,
  l1Distance,
  l2Distance,
} from '../../dialects/sqlite/vector-functions';
import { metadataToSchema } from '../../schema/schema';
import { buildDrizzleTables } from '../tables';
import {
  VectorSearchNotSupportedError,
  assertDimensions,
  toMetric,
  toNearOperand,
  toNearestOperand,
  vectorDistance,
} from '../query/vector';
import type { Model } from '../../types';

const DOC = 'api::doc.doc';

const models: Model[] = [
  {
    uid: DOC,
    tableName: 'docs',
    singularName: 'doc',
    attributes: {
      id: { type: 'increments' },
      title: { type: 'string' },
      embedding: {
        type: 'vector',
        dimensions: 3,
        vectorIndex: { metric: 'cosine' },
      },
    },
  } as Model,
];

describe('vector values', () => {
  const field = new VectorField({});

  test('are written as JSON text and read back as numbers', () => {
    expect(field.toDB([1, 0.5, -2])).toBe('[1,0.5,-2]');
    expect(field.toDB('[1, 2]')).toBe('[1,2]');
    expect(field.toDB(null)).toBeNull();
    expect(field.fromDB('[1,2]')).toEqual([1, 2]);
    expect(field.fromDB([1, 2])).toEqual([1, 2]);
  });

  test('reject anything but non-empty arrays of finite numbers', () => {
    expect(() => toVector([])).toThrow('non-empty');
    expect(() => toVector([1, 'a'])).toThrow('finite numbers');
    expect(() => toVector([1, Infinity])).toThrow('finite numbers');
    expect(() => toVector({})).toThrow();
  });
});

describe('vector operands', () => {
  test('$nearest takes a vector or { vector, metric }', () => {
    expect(toNearestOperand([1, 2])).toEqual({ vector: [1, 2], metric: 'cosine' });
    expect(toNearestOperand({ vector: [1, 2], metric: 'l2' })).toEqual({
      vector: [1, 2],
      metric: 'l2',
    });
    expect(() => toNearestOperand({ metric: 'l2' })).toThrow('$nearest');
  });

  test('$near takes { vector, distance, metric? }', () => {
    expect(toNearOperand({ vector: [1], distance: '0.5' })).toEqual({
      vector: [1],
      distance: 0.5,
      metric: 'cosine',
    });
    expect(() => toNearOperand({ vector: [1] })).toThrow('distance');
    expect(() => toMetric('dot')).toThrow('Unknown vector metric');
  });

  test('a query vector must have the attribute dimensions', () => {
    expect(() => assertDimensions([1, 2], 3, 'embedding')).toThrow('expected 3');
    expect(() => assertDimensions([1, 2, 3], 3, 'embedding')).not.toThrow();
  });
});

describe('vector distances', () => {
  const column = sql`${sql.identifier('docs')}.${sql.identifier('embedding')}`;

  test('use pgvector operators on postgres, with a bound vector', () => {
    const dialect = new PgDialect();
    const cases = { cosine: '<=>', l2: '<->', innerProduct: '<#>', l1: '<+>' } as const;

    for (const [metric, operator] of Object.entries(cases)) {
      const query = dialect.sqlToQuery(
        vectorDistance('postgres', column, [1, 2], metric as keyof typeof cases)
      );
      expect(query.sql).toContain(operator);
      expect(query.params).toEqual(['[1,2]']);
    }
  });

  test('are not supported on mysql', () => {
    expect(() => vectorDistance('mysql', column, [1])).toThrow(VectorSearchNotSupportedError);
  });

  test('match pgvector semantics on sqlite', () => {
    expect(cosineDistance('[1,0]', '[0,1]')).toBeCloseTo(1);
    expect(cosineDistance('[1,1]', '[2,2]')).toBeCloseTo(0);
    expect(l2Distance('[0,0]', '[3,4]')).toBe(5);
    expect(innerProduct('[1,2]', '[3,4]')).toBe(-11);
    expect(l1Distance('[0,0]', '[3,-4]')).toBe(7);
    expect(l2Distance(null, '[1]')).toBeNull();
    expect(() => l2Distance('[1]', '[1,2]')).toThrow('different dimensions');
  });
});

describe('vector columns', () => {
  test('are pgvector columns with an HNSW index on postgres, JSON text elsewhere', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-orm-vector-schema-'));
    const db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: path.join(dir, 'schema.db') },
        useNullAsDefault: true,
      },
      settings: { migrations: { dir: path.join(dir, 'migrations') } },
    } as any);

    try {
      await db.init({ models });
      const tableSchema = metadataToSchema(db.metadata);
      const docs = tableSchema.tables.find((table) => table.name === 'docs')!;

      expect(docs.columns.find((column) => column.name === 'embedding')).toMatchObject({
        type: 'vector',
        args: [3],
      });
      expect(docs.indexes.find((index) => index.vector)).toMatchObject({
        columns: ['embedding'],
        vector: { metric: 'cosine', method: 'hnsw' },
      });

      const { getTableConfig } = await import('drizzle-orm/pg-core');
      const pgDocs = buildDrizzleTables(tableSchema, { dialect: 'postgres' }).docs as any;
      const config = getTableConfig(pgDocs);
      expect(config.columns.find((column) => column.name === 'embedding')?.getSQLType()).toBe(
        'vector(3)'
      );
      expect(config.indexes[0].config.method).toBe('hnsw');
    } finally {
      await db.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('need positive integer dimensions', async () => {
    const db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      },
      settings: { migrations: { dir: os.tmpdir() } },
    } as any);
    const broken = [
      { ...models[0], attributes: { ...models[0].attributes, embedding: { type: 'vector' } } },
    ] as Model[];

    try {
      await db.init({ models: broken });
      expect(() => metadataToSchema(db.metadata)).toThrow('positive integer "dimensions"');
    } finally {
      await db.destroy();
    }
  });
});

describe.each(['knex', 'drizzle'] as const)('vector attributes on the %s engine', (engine) => {
  let dir: string;
  let db: Database;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), `strapi-orm-vector-${engine}-`));
    db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: path.join(dir, 'data.db') },
        useNullAsDefault: true,
      },
      settings: { engine, migrations: { dir: path.join(dir, 'migrations') } },
    } as any);
    await db.init({ models });
    await db.schema.sync();
    // the entity manager opens its transactions on the global strapi instance
    (global as any).strapi = { db };

    const q = db.query(DOC);
    await q.create({ data: { title: 'x', embedding: [1, 0, 0] } });
    await q.create({ data: { title: 'xy', embedding: [1, 1, 0] } });
    await q.create({ data: { title: 'y', embedding: [0, 1, 0] } });
    await q.create({ data: { title: 'none', embedding: null } });
  });

  afterAll(async () => {
    await db?.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('stores and reads vectors', async () => {
    const rows = await db.query(DOC).findMany({ select: ['title', 'embedding'], orderBy: 'id' });
    expect(rows).toEqual([
      { title: 'x', embedding: [1, 0, 0] },
      { title: 'xy', embedding: [1, 1, 0] },
      { title: 'y', embedding: [0, 1, 0] },
      { title: 'none', embedding: null },
    ]);
  });

  test('rejects malformed vectors', async () => {
    await expect(
      db.query(DOC).create({ data: { title: 'bad', embedding: [1, 'a', 0] } })
    ).rejects.toThrow('finite numbers');
  });

  const titles = (rows: Array<{ title: string }>) => rows.map((row) => row.title);

  if (engine === 'knex') {
    test('points vector search to the Drizzle engine', async () => {
      await expect(
        db.query(DOC).findMany({ orderBy: { embedding: { $nearest: [1, 0, 0] } } })
      ).rejects.toThrow('Drizzle query engine');
      await expect(
        db.query(DOC).findMany({
          where: { embedding: { $near: { vector: [1, 0, 0], distance: 1 } } },
        })
      ).rejects.toThrow('Drizzle query engine');
    });
    return;
  }

  test('sorts by distance with $nearest', async () => {
    const rows = await db.query(DOC).findMany({
      where: { embedding: { $notNull: true } },
      orderBy: { embedding: { $nearest: [0, 1, 0] } },
    });
    expect(titles(rows)).toEqual(['y', 'xy', 'x']);

    const l1 = await db.query(DOC).findMany({
      where: { embedding: { $notNull: true } },
      orderBy: [{ embedding: { $nearest: { vector: [1, 0.9, 0], metric: 'l1' } } }, 'title'],
      limit: 2,
    });
    expect(titles(l1)).toEqual(['xy', 'x']);
  });

  test('filters by distance with $near', async () => {
    const rows = await db.query(DOC).findMany({
      where: { embedding: { $near: { vector: [1, 0, 0], distance: 0.5 } } },
      orderBy: 'id',
    });
    expect(titles(rows)).toEqual(['x', 'xy']);

    const l2 = await db.query(DOC).count({
      where: { embedding: { $near: { vector: [0, 0, 0], distance: 1, metric: 'l2' } } },
    });
    expect(l2).toBe(2);
  });

  test('checks the query vector dimensions', async () => {
    await expect(
      db.query(DOC).findMany({ orderBy: { embedding: { $nearest: [1, 0] } } })
    ).rejects.toThrow('expected 3');
  });

  test('combines a nearest-neighbour sort with column sorts', async () => {
    const rows = await db.query(DOC).findMany({
      orderBy: [{ embedding: { $nearest: [1, 0, 0] } }, { title: 'desc' }],
    });
    // sqlite sorts the null distance first
    expect(titles(rows)).toEqual(['none', 'x', 'xy', 'y']);
  });
});

/**
 * Postgres with pgvector, when ORM_TEST_POSTGRES holds a JSON connection config
 * (e.g. the `pgvector/pgvector` image).
 */
const postgres = process.env.ORM_TEST_POSTGRES;

(postgres ? describe : describe.skip)('vector attributes on postgres (pgvector)', () => {
  let db: Database;

  beforeAll(async () => {
    db = new Database({
      connection: { client: 'postgres', connection: JSON.parse(postgres!) },
      settings: { engine: 'drizzle', migrations: { dir: os.tmpdir() } },
    } as any);
    await db.init({ models });
    await db.connection.raw('DROP TABLE IF EXISTS docs, strapi_database_schema CASCADE');
    await db.schema.sync();
    (global as any).strapi = { db };

    const q = db.query(DOC);
    await q.create({ data: { title: 'x', embedding: [1, 0, 0] } });
    await q.create({ data: { title: 'xy', embedding: [1, 1, 0] } });
    await q.create({ data: { title: 'y', embedding: [0, 1, 0] } });
  });

  afterAll(async () => {
    await db?.connection.raw('DROP TABLE IF EXISTS docs CASCADE');
    await db?.destroy();
  });

  test('creates a vector(n) column and an HNSW index', async () => {
    const { rows: columns } = await db.connection.raw(
      `select format_type(atttypid, atttypmod) as type from pg_attribute
       where attrelid = 'docs'::regclass and attname = 'embedding'`
    );
    expect(columns[0].type).toBe('vector(3)');

    const { rows: indexes } = await db.connection.raw(
      `select indexdef from pg_indexes where tablename = 'docs' and indexdef like '%hnsw%'`
    );
    expect(indexes[0].indexdef).toContain('vector_cosine_ops');
  });

  test('a second sync changes nothing', async () => {
    expect(await db.schema.syncSchema()).toBe('UNCHANGED');
  });

  test('reads vectors back as numbers', async () => {
    const rows = await db.query(DOC).findMany({ select: ['embedding'], orderBy: 'id' });
    expect(rows.map((row: { embedding: number[] }) => row.embedding)).toEqual([
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ]);
  });

  test('sorts and filters by distance', async () => {
    const titles = (rows: Array<{ title: string }>) => rows.map((row) => row.title);

    expect(
      titles(await db.query(DOC).findMany({ orderBy: { embedding: { $nearest: [0, 1, 0] } } }))
    ).toEqual(['y', 'xy', 'x']);

    expect(
      titles(
        await db.query(DOC).findMany({
          where: { embedding: { $near: { vector: [1, 0, 0], distance: 0.5 } } },
          orderBy: 'id',
        })
      )
    ).toEqual(['x', 'xy']);

    for (const metric of ['l2', 'innerProduct', 'l1']) {
      const rows = await db.query(DOC).findMany({
        orderBy: [{ embedding: { $nearest: { vector: [1, 0.9, 0], metric } } }, 'title'],
        limit: 1,
      });
      expect(titles(rows)).toEqual(['xy']);
    }
  });
});
