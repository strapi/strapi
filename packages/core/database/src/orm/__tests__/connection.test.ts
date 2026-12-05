import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import { createConnectionLock, createOrmConnection, type OrmConnection } from '../connection';

const items = sqliteTable('items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  value: text('value'),
});

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

describe('sqlite connection', () => {
  let connection: OrmConnection;

  const values = async () =>
    (await connection.db.select().from(items).orderBy(items.id)).map(
      (row: { value: string }) => row.value
    );

  beforeEach(async () => {
    connection = await createOrmConnection({
      client: 'sqlite',
      connection: { filename: ':memory:' },
    });
    await connection.db.run(
      sql`create table items (id integer primary key autoincrement, value text)`
    );
  });

  afterEach(async () => {
    await connection.close();
  });

  test('rolls back writes made after an await', async () => {
    await expect(
      connection.transaction(async (tx) => {
        await tx.insert(items).values({ value: 'a' });
        await sleep(5);
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    expect(await values()).toEqual([]);
  });

  test('rolls back a savepoint and commits the transaction', async () => {
    const trx = await connection.begin();
    await trx.db.insert(items).values({ value: 'outer' });

    const sp = await trx.savepoint();
    await sp.db.insert(items).values({ value: 'inner' });
    await sleep(5);
    await sp.rollback();

    await trx.commit();

    expect(await values()).toEqual(['outer']);
  });

  test('a lifted transaction commits or rolls back later', async () => {
    const committed = await connection.begin();
    await committed.db.insert(items).values({ value: 'kept' });
    await sleep(5);
    await committed.commit();

    const rolledBack = await connection.begin();
    await rolledBack.db.insert(items).values({ value: 'dropped' });
    await sleep(5);
    await rolledBack.rollback();

    expect(await values()).toEqual(['kept']);
  });

  test('a write outside the transaction waits for it to end', async () => {
    const running = connection
      .transaction(async (tx) => {
        await tx.insert(items).values({ value: 'tx' });
        await sleep(20);
        throw new Error('rollback');
      })
      .catch(() => undefined);

    await sleep(5);
    await connection.db.insert(items).values({ value: 'outside' });
    await running;

    expect(await values()).toEqual(['outside']);
  });

  test('returns inserted rows', async () => {
    const rows = await connection.db.insert(items).values({ value: 'x' }).returning();
    expect(rows).toEqual([{ id: 1, value: 'x' }]);
  });
});

describe('createConnectionLock', () => {
  test('runs callers one at a time, in order', async () => {
    const lock = createConnectionLock();
    const order: string[] = [];

    const release = await lock.acquire();
    const first = lock.run(() => order.push('first'));
    const second = lock.run(() => order.push('second'));

    await sleep(5);
    order.push('holder');
    release();
    await Promise.all([first, second]);

    expect(order).toEqual(['holder', 'first', 'second']);
  });
});

/**
 * Lifted transactions on the pooled drivers. Runs when the databases are reachable:
 * ORM_TEST_POSTGRES / ORM_TEST_MYSQL hold JSON connection configs.
 */
const pooled: Array<['postgres' | 'mysql', string | undefined]> = [
  ['postgres', process.env.ORM_TEST_POSTGRES],
  ['mysql', process.env.ORM_TEST_MYSQL],
];

describe.each(pooled)('%s connection', (client, config) => {
  const run = config ? test : test.skip;
  let connection: OrmConnection;

  const table = 'strapi_orm_connection_test';

  beforeAll(async () => {
    if (!config) return;
    connection = await createOrmConnection({ client, connection: JSON.parse(config) });
    await connection.db.execute(sql.raw(`drop table if exists ${table}`));
    await connection.db.execute(sql.raw(`create table ${table} (value varchar(20))`));
  });

  afterAll(async () => {
    if (!config) return;
    await connection.db.execute(sql.raw(`drop table if exists ${table}`));
    await connection.close();
  });

  const values = async (): Promise<string[]> => {
    const result = await connection.db.execute(
      sql.raw(`select value from ${table} order by value`)
    );
    const rows = Array.isArray(result) ? result[0] : result.rows;
    return rows.map((row: { value: string }) => row.value);
  };

  run('commits, rolls back and rolls back a savepoint', async () => {
    const insert = (db: any, value: string) =>
      db.execute(sql`insert into ${sql.raw(table)} (value) values (${value})`);

    const kept = await connection.begin();
    await insert(kept.db, 'a-kept');
    const sp = await kept.savepoint();
    await insert(sp.db, 'b-savepoint');
    await sp.rollback();
    await sleep(5);
    await kept.commit();

    const dropped = await connection.begin();
    await insert(dropped.db, 'c-dropped');
    await dropped.rollback();

    await expect(
      connection.transaction(async (tx) => {
        await insert(tx, 'd-thrown');
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    expect(await values()).toEqual(['a-kept']);
  });
});
