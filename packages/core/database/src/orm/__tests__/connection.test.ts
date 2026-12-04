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
    await connection.transaction(async (tx) => {
      await tx.insert(items).values({ value: 'outer' });
      await expect(
        tx.transaction(async (savepoint: typeof tx) => {
          await savepoint.insert(items).values({ value: 'inner' });
          await sleep(5);
          throw new Error('savepoint');
        })
      ).rejects.toThrow('savepoint');
    });

    expect(await values()).toEqual(['outer']);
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
  test('serialises callers and lets the holder re-enter', async () => {
    const lock = createConnectionLock();
    const order: string[] = [];

    const held = lock.hold(async () => {
      order.push('hold:start');
      await sleep(10);
      await lock.run(() => order.push('hold:reenter'));
      order.push('hold:end');
    });

    await sleep(1);
    await lock.run(() => order.push('other'));
    await held;

    expect(order).toEqual(['hold:start', 'hold:reenter', 'hold:end', 'other']);
  });
});
