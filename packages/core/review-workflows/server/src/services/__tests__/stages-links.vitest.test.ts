/**
 * Runs the queries of the stages service that write the stage links and timestamps directly on
 * a real SQLite database, on both query engines.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database, drizzleOrm } from '@strapi/database';
import type { Core, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import stagesFactory from '../stages';
import { STAGE_MODEL_UID } from '../../constants/workflows';

vi.mock('../../utils', () => ({
  getService: vi.fn(() => ({ sendDidChangeEntryStage: vi.fn() })),
}));

const { asc, inArray } = drizzleOrm;

const PRODUCT_UID: UID.ContentType = 'api::product.product';
const LINK_TABLE = 'rw_products_strapi_stage_lnk';

const models = [
  {
    uid: STAGE_MODEL_UID,
    tableName: 'rw_stages',
    singularName: 'workflow-stage',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
    },
  },
  {
    uid: PRODUCT_UID,
    tableName: 'rw_products',
    singularName: 'product',
    attributes: {
      id: { type: 'increments' },
      documentId: { type: 'string' },
      locale: { type: 'string' },
      updatedAt: { type: 'datetime' },
      strapi_stage: { type: 'relation', relation: 'oneToOne', target: STAGE_MODEL_UID },
    },
  },
];

const TABLES = [LINK_TABLE, 'rw_products', 'rw_stages', 'strapi_database_schema'];

type Engine = 'knex' | 'drizzle';

const withDatabase = async <T>(
  dir: string,
  engine: Engine,
  fn: (db: Database, service: ReturnType<typeof stagesFactory>) => Promise<T>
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
    for (const table of TABLES) {
      await db.connection.schema.dropTableIfExists(table);
    }
    await db.schema.sync();

    for (const name of ['To do', 'Review', 'Done']) {
      await db.query(STAGE_MODEL_UID).create({ data: { name } });
    }

    const strapi = {
      db,
      documents: vi.fn(() => ({ update: vi.fn(async () => ({ id: 1 })) })),
    } as unknown as Core.Strapi;

    return await fn(db, stagesFactory({ strapi }));
  } finally {
    await db.destroy();
  }
};

const readLinks = async (db: Database) => {
  const links = db.table(LINK_TABLE) as any;
  const rows = await db
    .drizzle()
    .select({ product: links.product_id, stage: links.workflow_stage_id })
    .from(links)
    .orderBy(asc(links.product_id), asc(links.workflow_stage_id));

  return rows.map((row: { product: number; stage: number }) => [row.product, row.stage]);
};

const linkScenario = (dir: string, engine: Engine) =>
  withDatabase(dir, engine, async (db, service) => {
    const seen: unknown[] = [];

    // Product 1 is in stage 1, product 2 in stage 2, product 3 in no stage
    await db.query(PRODUCT_UID).create({ data: { documentId: 'p1', strapi_stage: 1 } });
    await db.query(PRODUCT_UID).create({ data: { documentId: 'p2', strapi_stage: 2 } });
    await db.query(PRODUCT_UID).create({ data: { documentId: 'p3' } });

    // Every link goes to stage 2
    await service.updateEntitiesStage(PRODUCT_UID, { toStageId: 2 });
    seen.push(await readLinks(db));

    // The entities in no stage get a link to stage 3
    await service.updateEntitiesStage(PRODUCT_UID, { fromStageId: null, toStageId: 3 });
    seen.push(await readLinks(db));

    // The entities in stage 2 get a link to stage 1
    await service.updateEntitiesStage(PRODUCT_UID, { fromStageId: 2, toStageId: 1 });
    seen.push(await readLinks(db));

    await service.deleteAllEntitiesStage(PRODUCT_UID);
    seen.push(await readLinks(db));

    return seen;
  });

describe('stages service on SQLite', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-rw-stages-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test.each(['knex', 'drizzle'] as const)(
    'moves, adds and deletes the stage links on the %s engine',
    async (engine) => {
      await expect(linkScenario(dir, engine)).resolves.toEqual([
        [
          [1, 2],
          [2, 2],
        ],
        [
          [1, 2],
          [2, 2],
          [3, 3],
        ],
        [
          [1, 1],
          [1, 2],
          [2, 1],
          [2, 2],
          [3, 3],
        ],
        [],
      ]);
    }
  );

  test.each(['knex', 'drizzle'] as const)(
    'restores the updatedAt of an entity whose stage changed, as the engine stores it, on the %s engine',
    async (engine) => {
      await withDatabase(dir, engine, async (db, service) => {
        const product = await db.query(PRODUCT_UID).create({ data: { documentId: 'p1' } });
        const updatedAt = '2026-01-02T03:04:05.000Z';

        await service.updateEntity(
          { id: product.id, documentId: 'p1', locale: 'en', updatedAt },
          PRODUCT_UID,
          2
        );

        const [row] = await db
          .queryBuilder(PRODUCT_UID)
          .select(['updatedAt'])
          .where({ id: product.id })
          .execute<Array<{ updatedAt: string }>>();
        expect(row.updatedAt).toBe(updatedAt);

        // Stored in the same format as the timestamps the engine writes itself
        const reference = await db.query(PRODUCT_UID).create({ data: { documentId: 'p2' } });
        const products = db.table('rw_products') as any;
        const raw: Array<{ id: number; updated_at: unknown }> = await db
          .drizzle()
          .select({ id: products.id, updated_at: products.updated_at })
          .from(products)
          .where(inArray(products.id, [product.id, reference.id]));
        expect(typeof raw[0].updated_at).toBe(typeof raw[1].updated_at);
      });
    }
  );
});
