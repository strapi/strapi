import knex from 'knex';
import type { Knex } from 'knex';
import { createEntityManager } from '../../entity-manager';
import { createMetadata } from '../../metadata';
import { createScopeRegistry } from '../scopes';
import { metadataToSchema } from '../../schema/schema';
import type { Database } from '../..';
import type { Model } from '../../types';

const ITEM_UID = 'api::item.item';

const models = [
  {
    uid: ITEM_UID,
    singularName: 'item',
    pluralName: 'items',
    tableName: 'items',
    attributes: {
      id: { type: 'increments' },
      title: { type: 'string' },
    },
  },
] as Model[];

const setup = async (connection: Knex, rowCount: number) => {
  const metadata = createMetadata(models);
  const schema = metadataToSchema(metadata);

  for (const table of schema.tables) {
    await connection.schema.createTable(table.name, (t) => {
      for (const column of table.columns) {
        if (column.type === 'increments') {
          t.increments(column.name);
        } else {
          t.string(column.name);
        }
      }
    });
  }

  const rows = Array.from({ length: rowCount }, (_, i) => ({
    title: i % 2 === 0 ? 'group-a' : 'group-b',
  }));

  for (let i = 0; i < rows.length; i += 200) {
    await connection('items').insert(rows.slice(i, i + 200));
  }

  const db = {
    connection,
    metadata,
    config: { settings: {} },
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
  } as unknown as Database;

  db.entityManager = createEntityManager(db);
  return db.entityManager;
};

describe('QueryBuilder stream order stability', () => {
  const ROW_COUNT = 1200; // > default batchSize (500) so streaming spans 3 pages
  let connection: Knex;
  let em: ReturnType<typeof createEntityManager>;
  let statements: { sql: string; bindings: unknown[] }[];

  beforeEach(async () => {
    connection = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    em = await setup(connection, ROW_COUNT);
    statements = [];
    connection.on('query', ({ sql, bindings }) => statements.push({ sql, bindings }));
  });

  afterEach(async () => {
    await connection.destroy();
  });

  it('streams all rows across multiple pages ordered by id asc when no orderBy is given', async () => {
    const results = await em.createQueryBuilder(ITEM_UID).select('*').stream().toArray();

    expect(results).toHaveLength(ROW_COUNT);
    expect(results.map((r) => r.id)).toEqual(Array.from({ length: ROW_COUNT }, (_, i) => i + 1));
    expect(statements.length).toBe(3);
    for (const stmt of statements) {
      expect(stmt.sql).toMatch(/order by [`"]?t0[`"]?\.[`"]?id[`"]? asc/i);
    }
  });

  it('appends id asc as a tie-breaker when streaming with a non-unique orderBy', async () => {
    const results = await em
      .createQueryBuilder(ITEM_UID)
      .select('*')
      .orderBy({ title: 'asc' })
      .stream()
      .toArray();

    expect(results).toHaveLength(ROW_COUNT);
    const ids = results.map((r) => r.id);
    expect(new Set(ids).size).toBe(ROW_COUNT);
    expect(statements[0].sql).toMatch(
      /order by [`"]?t0[`"]?\.[`"]?title[`"]? asc, [`"]?t0[`"]?\.[`"]?id[`"]? asc/i
    );
  });

  it('preserves explicit id desc ordering when streaming', async () => {
    const results = await em
      .createQueryBuilder(ITEM_UID)
      .select('*')
      .orderBy({ id: 'desc' })
      .stream()
      .toArray();

    expect(results).toHaveLength(ROW_COUNT);
    expect(results.map((r) => r.id)).toEqual(
      Array.from({ length: ROW_COUNT }, (_, i) => ROW_COUNT - i)
    );
  });
});
