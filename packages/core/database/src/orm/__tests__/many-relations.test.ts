/**
 * Populating more relations than MySQL can join in one statement (61 tables), on Postgres and
 * MySQL when ORM_TEST_POSTGRES / ORM_TEST_MYSQL hold JSON connection configs.
 */
import os from 'node:os';

import { Database } from '../..';
import type { Model } from '../../types';

const HUB = 'api::hub.hub';
const LEAF = 'api::leaf.leaf';
const RELATIONS = 110;

const names = Array.from({ length: RELATIONS }, (_, i) => `r${i}`);

const base = (uid: string, tableName: string, attributes: Record<string, unknown>): Model =>
  ({
    uid,
    tableName,
    singularName: uid.split('.').pop()!,
    attributes: { id: { type: 'increments' }, ...attributes },
  }) as Model;

const models: Model[] = [
  base(HUB, 'mr_hubs', {
    title: { type: 'string' },
    // each relation goes through a join table: two tables per populated relation
    ...Object.fromEntries(
      names.map((name) => [name, { type: 'relation', relation: 'manyToOne', target: LEAF }])
    ),
  }),
  base(LEAF, 'mr_leaves', { name: { type: 'string' } }),
];

const read = async (client: string, connection: unknown, engine: 'knex' | 'drizzle') => {
  const db = new Database({
    connection: { client, connection },
    settings: { engine, migrations: { dir: os.tmpdir() } },
  } as any);
  await db.init({ models });
  const tables = [
    ...names.map((name) => (db.metadata.get(HUB).attributes[name] as any).joinTable.name),
    'mr_hubs',
    'mr_leaves',
    'strapi_database_schema',
  ].join(', ');
  await db.connection.raw(`DROP TABLE IF EXISTS ${tables}`);
  await db.schema.sync();
  (global as any).strapi = { db };

  try {
    const leaf = await db.query(LEAF).create({ data: { name: 'leaf' } });
    await db.query(HUB).create({ data: { title: 'a', r0: leaf.id, r109: leaf.id } });
    await db.query(HUB).create({ data: { title: 'b', r20: leaf.id } });

    return await db.query(HUB).findMany({
      populate: Object.fromEntries(names.map((name) => [name, true])),
      orderBy: 'id',
    });
  } finally {
    await db.connection.raw(`DROP TABLE IF EXISTS ${tables}`);
    await db.destroy();
  }
};

describe.each([
  ['postgres', process.env.ORM_TEST_POSTGRES],
  ['mysql', process.env.ORM_TEST_MYSQL],
])('many populated relations on %s', (client, config) => {
  (config ? test : test.skip)(
    'load like the Knex engine',
    async () => {
      const connection = JSON.parse(config!);
      const expected = await read(client, connection, 'knex');
      const actual = await read(client, connection, 'drizzle');

      expect(actual).toEqual(expected);
      expect(actual[0].r109).toMatchObject({ name: 'leaf' });
      expect(actual[1].r0).toBeNull();
    },
    120_000
  );
});
