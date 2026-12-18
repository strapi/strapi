import { describe, it, expect, afterEach } from 'vitest';
import type { Knex } from 'knex';

import { createConnection } from '../../connection';
import SqliteDialect from '../sqlite';
import { normalizeSafeIntegers } from '../sqlite/safe-integers';
import BigIntegerField from '../../fields/biginteger';

describe('normalizeSafeIntegers', () => {
  it('returns a number for a BigInt inside the safe range', () => {
    expect(normalizeSafeIntegers(12345n)).toBe(12345);
    expect(normalizeSafeIntegers(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    expect(normalizeSafeIntegers(BigInt(Number.MIN_SAFE_INTEGER))).toBe(Number.MIN_SAFE_INTEGER);
  });

  it('returns a decimal string for a BigInt outside the safe range', () => {
    expect(normalizeSafeIntegers(9007199254740993n)).toBe('9007199254740993');
    expect(normalizeSafeIntegers(-9007199254740993n)).toBe('-9007199254740993');
    expect(normalizeSafeIntegers(9223372036854775807n)).toBe('9223372036854775807');
  });

  it('converts values inside rows and lists and leaves other values alone', () => {
    const date = new Date(0);
    const buffer = Buffer.from('a');

    expect(
      normalizeSafeIntegers([
        { id: 1n, big: 9007199254740993n, name: 'a', none: null, date, buffer },
      ])
    ).toEqual([{ id: 1, big: '9007199254740993', name: 'a', none: null, date, buffer }]);
  });
});

describe('sqlite biginteger columns', () => {
  let connection: Knex | undefined;

  afterEach(async () => {
    await connection?.destroy();
    connection = undefined;
  });

  const createSqliteConnection = () => {
    const db: { connection?: Knex } = {};
    const dialect = new SqliteDialect(db as any);

    db.connection = createConnection(
      {
        client: 'sqlite',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
        pool: { min: 1, max: 1 },
      },
      {
        pool: {
          afterCreate(nativeConnection: unknown, done: (err: Error | null, conn: unknown) => void) {
            dialect.initialize(nativeConnection).then(() => done(null, nativeConnection));
          },
        },
      }
    );

    connection = db.connection;
    return db.connection;
  };

  it('reads a value above 2^53 exactly', async () => {
    const knex = createSqliteConnection();
    await knex.schema.createTable('probes', (table) => {
      table.increments('id');
      table.bigInteger('big');
    });

    await knex('probes').insert([{ big: '9007199254740993' }, { big: '12345' }, { big: null }]);

    const rows = await knex('probes').select('id', 'big').orderBy('id');
    const field = new BigIntegerField({});

    expect(rows.map((row) => row.big)).toEqual(['9007199254740993', 12345, null]);
    expect(rows.map((row) => field.fromDB(row.big))).toEqual(['9007199254740993', '12345', null]);
  });

  it('keeps the exact value when it is written back unchanged', async () => {
    const knex = createSqliteConnection();
    await knex.schema.createTable('probes', (table) => {
      table.increments('id');
      table.bigInteger('big');
    });
    await knex('probes').insert({ big: '9007199254740993' });

    const [row] = await knex('probes').select('big');
    await knex('probes').update({ big: new BigIntegerField({}).toDB(row.big) });

    const [stored] = await knex('probes').select(knex.raw('cast(big as text) as big'));
    expect(stored.big).toBe('9007199254740993');
  });

  it('still returns numbers for ids, counts and inserted ids', async () => {
    const knex = createSqliteConnection();
    await knex.schema.createTable('probes', (table) => {
      table.increments('id');
      table.bigInteger('big');
    });

    const inserted = await knex('probes').insert({ big: 1 }).returning('id');
    const [count] = await knex('probes').count('* as total');

    expect(inserted).toEqual([{ id: 1 }]);
    expect(count.total).toBe(1);
  });
});
