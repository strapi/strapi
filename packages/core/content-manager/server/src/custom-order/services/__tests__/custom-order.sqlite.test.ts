/**
 * Runs `assignMissingPositions` on a real SQLite database, on both query engines, to check the
 * SQL it writes: the derived tables, the correlated sub queries and the update order.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '@strapi/database';
import type { UID } from '@strapi/types';

import { POSITION_ATTRIBUTE } from '../../constants';
import { createCustomOrderService } from '../custom-order';

jest.mock('../../../services/utils/store', () => ({
  __esModule: true,
  default: { getAllConfigurations: jest.fn(async () => []) },
}));

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const TABLE = 'co_articles';

const models = [
  {
    uid: 'strapi::core-store',
    tableName: 'strapi_core_store_settings',
    singularName: 'core-store',
    attributes: {
      id: { type: 'increments' },
      key: { type: 'string' },
      value: { type: 'text' },
    },
  },
  {
    uid: ARTICLE_UID,
    tableName: TABLE,
    singularName: 'article',
    attributes: {
      id: { type: 'increments' },
      documentId: { type: 'string' },
      locale: { type: 'string' },
      [POSITION_ATTRIBUTE]: { type: 'integer' },
    },
  },
];

type Row = { documentId: string; locale: string; position: number | null };

const withDatabase = async <T>(
  dir: string,
  engine: 'knex' | 'drizzle',
  fn: (db: Database) => Promise<T>
) => {
  const db = new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: path.join(dir, `${engine}.db`) },
      useNullAsDefault: true,
    },
    settings: { engine, forceMigration: true, migrations: { dir: path.join(dir, 'migrations') } },
    logger: { debug() {}, info() {}, warn() {}, error: console.error },
  } as any);
  await db.init({ models: models as any });
  (global as any).strapi = { db };

  try {
    for (const table of [TABLE, 'strapi_core_store_settings', 'strapi_database_schema']) {
      await db.connection.schema.dropTableIfExists(table);
    }
    await db.schema.sync();
    return await fn(db);
  } finally {
    await db.destroy();
  }
};

/** Writes the rows in order (their id follows it), assigns the positions, reads them back */
const assign = async (dir: string, engine: 'knex' | 'drizzle', rows: Row[]) =>
  withDatabase(dir, engine, async (db) => {
    for (const { documentId, locale, position } of rows) {
      await db
        .queryBuilder(ARTICLE_UID)
        .insert({ documentId, locale, [POSITION_ATTRIBUTE]: position })
        .execute();
    }

    const strapi = {
      db,
      getModel: () => ({ attributes: { [POSITION_ATTRIBUTE]: { type: 'integer' } } }),
      log: { warn: jest.fn() },
    };

    await createCustomOrderService({ strapi: strapi as any }).assignMissingPositions(ARTICLE_UID);

    const result = await db
      .queryBuilder(ARTICLE_UID)
      .select(['id', POSITION_ATTRIBUTE])
      .orderBy('id')
      .execute<Array<{ id: number; [POSITION_ATTRIBUTE]: number | string | null }>>();

    return result.map((row) => [row.id, Number(row[POSITION_ATTRIBUTE])]);
  });

describe('assignMissingPositions on SQLite', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-custom-order-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe.each(['knex', 'drizzle'] as const)('on the %s engine', (engine) => {
    test('Orders the documents by creation when nothing is ordered yet', async () => {
      const positions = await assign(dir, engine, [
        { documentId: 'a', locale: 'en', position: null },
        { documentId: 'b', locale: 'en', position: null },
        { documentId: 'a', locale: 'fr', position: null },
        { documentId: 'c', locale: 'en', position: null },
      ]);

      // Every row of a document takes the id of the first row of the document
      expect(positions).toEqual([
        [1, 1],
        [2, 2],
        [3, 1],
        [4, 4],
      ]);
    });

    test('Gives rows the position of their document, puts the others on top, most recent first', async () => {
      const positions = await assign(dir, engine, [
        { documentId: 'a', locale: 'en', position: 3 },
        { documentId: 'b', locale: 'en', position: 5 },
        { documentId: 'a', locale: 'fr', position: null },
        { documentId: 'c', locale: 'en', position: null },
        { documentId: 'd', locale: 'en', position: null },
        { documentId: 'd', locale: 'fr', position: null },
      ]);

      expect(positions).toEqual([
        [1, 3],
        [2, 5],
        // The position of its document
        [3, 3],
        // Above the top (3), the most recent document first
        [4, 3 - 4],
        [5, 3 - 5],
        [6, 3 - 5],
      ]);
    });
  });
});
