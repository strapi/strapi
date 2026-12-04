/**
 * Row locks (`qb.forUpdate()`) on the Drizzle engine, on Postgres and MySQL when
 * ORM_TEST_POSTGRES / ORM_TEST_MYSQL hold JSON connection configs. SQLite has no row locks: its
 * single connection serialises writers.
 */
import os from 'node:os';

import { Database } from '../..';
import type { Model } from '../../types';

const COUNTER = 'api::counter.counter';

const models: Model[] = [
  {
    uid: COUNTER,
    tableName: 'lock_counters',
    singularName: 'counter',
    attributes: { id: { type: 'increments' }, value: { type: 'integer' } },
  } as Model,
];

describe.each([
  ['postgres', process.env.ORM_TEST_POSTGRES],
  ['mysql', process.env.ORM_TEST_MYSQL],
])('row locks on %s', (client, config) => {
  let db: Database;

  beforeAll(async () => {
    if (!config) return;
    db = new Database({
      connection: { client, connection: JSON.parse(config) },
      settings: { engine: 'drizzle', migrations: { dir: os.tmpdir() } },
    } as any);
    await db.init({ models });
    await db.connection.raw('DROP TABLE IF EXISTS lock_counters, strapi_database_schema');
    await db.schema.sync();
    (global as any).strapi = { db };
  });

  afterAll(async () => {
    await db?.connection.raw('DROP TABLE IF EXISTS lock_counters');
    await db?.destroy();
  });

  (config ? test : test.skip)(
    'forUpdate() makes concurrent read-then-write transactions wait for each other',
    async () => {
      const { id } = await db.query(COUNTER).create({ data: { value: 0 } });

      const increment = () =>
        db.transaction(async () => {
          const row = await db
            .queryBuilder(COUNTER)
            .select(['value'])
            .where({ id })
            .forUpdate()
            .first()
            .execute<{ value: number }>();
          // leave time for the other transaction to read, were it not blocked
          await new Promise((resolve) => {
            setTimeout(resolve, 50);
          });
          await db.query(COUNTER).update({ where: { id }, data: { value: row.value + 1 } });
        });

      await Promise.all([increment(), increment(), increment()]);

      const { value } = await db.query(COUNTER).findOne({ where: { id } });
      expect(value).toBe(3);
    }
  );
});
