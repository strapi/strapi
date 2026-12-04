import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createConnection } from '../connection';
import type { Connection } from '../connection';

describe('Transaction#savepoint', () => {
  let connection: Connection;

  beforeEach(async () => {
    connection = createConnection({ client: 'sqlite', connection: { filename: ':memory:' } });
    await connection.execute('create table items (id integer primary key, name text)');
  });

  afterEach(async () => {
    await connection.destroy();
  });

  it('runs concurrent savepoints of one transaction one after the other', async () => {
    const trx = await connection.transaction();
    const events: string[] = [];

    const work = async (name: string, fail: boolean) => {
      const sp = await trx.savepoint();
      events.push(`start ${name}`);
      await sp.execute(`insert into items (name) values ('${name}')`);
      // let the other savepoint try to run in between
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
      events.push(`end ${name}`);
      if (fail) {
        await sp.rollback();
      } else {
        await sp.commit();
      }
    };

    await Promise.all([work('a', false), work('b', true), work('c', false)]);
    await trx.commit();

    expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    const { rows } = await connection.execute('select name from items order by id');
    expect(rows.map((row) => row.name)).toEqual(['a', 'c']);
  });

  it('opens the next savepoint once the previous one is released', async () => {
    const trx = await connection.transaction();

    const first = await trx.savepoint();
    await first.commit();
    const second = await trx.savepoint();
    await second.execute(`insert into items (name) values ('b')`);
    await second.commit();
    await trx.commit();

    const { rows } = await connection.execute('select count(*) as count from items');
    expect(rows[0].count).toBe(1);
  });
});
