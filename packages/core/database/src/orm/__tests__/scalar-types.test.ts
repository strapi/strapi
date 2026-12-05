/**
 * Every scalar type read back by both engines, on Postgres and MySQL when ORM_TEST_POSTGRES /
 * ORM_TEST_MYSQL hold JSON connection configs: from a plain select, and through a populated
 * relation, which RQB reads from JSON (`json_object` on MySQL) and the Knex engine from a
 * second select.
 */
import os from 'node:os';

import { Database } from '../..';
import type { Model } from '../../types';

const ITEM = 'api::item.item';
const OWNER = 'api::owner.owner';

const base = (uid: string, tableName: string, attributes: Record<string, unknown>): Model =>
  ({
    uid,
    tableName,
    singularName: uid.split('.').pop()!,
    attributes: { id: { type: 'increments' }, ...attributes },
  }) as Model;

const models: Model[] = [
  base(ITEM, 'scalar_items', {
    text: { type: 'string' },
    count: { type: 'integer' },
    big: { type: 'biginteger' },
    ratio: { type: 'float' },
    price: { type: 'decimal' },
    flag: { type: 'boolean' },
    day: { type: 'date' },
    at: { type: 'time' },
    when: { type: 'datetime' },
    stamp: { type: 'timestamp' },
    meta: { type: 'json' },
    // left out of the data: written from the attribute default
    options: { type: 'json', default: { a: 1 } },
  }),
  base(OWNER, 'scalar_owners', {
    name: { type: 'string' },
    items: { type: 'relation', relation: 'manyToMany', target: ITEM },
  }),
];

const TABLES = 'scalar_owners_items_lnk, scalar_owners, scalar_items, strapi_database_schema';

const item = {
  text: 'a',
  count: 7,
  big: '9007199254740993',
  ratio: 1.5,
  price: 12.34,
  flag: true,
  day: '2024-01-02',
  at: '10:15:30.123',
  when: '2024-01-01T10:00:00.123Z',
  stamp: '2024-01-01T11:00:00.000Z',
  meta: { a: [1, 2] },
};

const read = async (client: string, connection: unknown, engine: 'knex' | 'drizzle') => {
  const db = new Database({
    connection: { client, connection },
    settings: { engine, migrations: { dir: os.tmpdir() } },
  } as any);
  await db.init({ models });
  await db.connection.raw(`DROP TABLE IF EXISTS ${TABLES}`);
  await db.schema.sync();
  (global as any).strapi = { db };

  try {
    const { id } = await db.query(ITEM).create({ data: item });
    await db.query(OWNER).create({ data: { name: 'o', items: [id] } });

    const items = await db.query(ITEM).findMany({});
    const owners = await db.query(OWNER).findMany({ populate: { items: true } });
    return { items, owners };
  } finally {
    await db.connection.raw(`DROP TABLE IF EXISTS ${TABLES}`);
    await db.destroy();
  }
};

describe.each([
  ['postgres', process.env.ORM_TEST_POSTGRES],
  ['mysql', process.env.ORM_TEST_MYSQL],
])('scalar types on %s', (client, config) => {
  (config ? test : test.skip)('read the same on both engines, populated or not', async () => {
    const connection = JSON.parse(config!);
    const expected = await read(client, connection, 'knex');
    const actual = await read(client, connection, 'drizzle');

    expect(actual).toEqual(expected);
    expect(actual.items[0]).toMatchObject({ options: { a: 1 } });
    // a populated relation reads the same values as a plain select
    expect(actual.owners[0].items[0]).toEqual(actual.items[0]);
  });
});
