import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Database } from '..';
import { QueryTimeoutError } from '../connection';
import { withTimeout } from '../connection/utils';
import type { Model } from '../types';
import { createTestSql } from './sql.test.utils';

// The SQLite dialect resolves the filename to an absolute path, so use a real temporary file
const tempDbFile = () =>
  path.join(
    os.tmpdir(),
    `strapi-query-timeout-${process.pid}-${Math.random().toString(36).slice(2)}.db`
  );

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

const ITEM_UID = 'api::item.item';

const itemModel: Model = {
  uid: ITEM_UID,
  singularName: 'item',
  tableName: 'items',
  attributes: {
    id: { type: 'increments' },
    name: { type: 'string' },
  },
};

const createSqliteDb = (settings: Record<string, unknown> = {}) =>
  new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: tempDbFile() },
    },
    settings: { migrations: { dir: os.tmpdir() }, ...settings },
    logger: silentLogger,
  });

describe('settings.queryTimeout', () => {
  let db: Database | undefined;

  afterEach(async () => {
    await db?.destroy();
    db = undefined;
  });

  describe('validation', () => {
    it.each([['5000'], [0], [-1], [Number.NaN], [Number.POSITIVE_INFINITY]])(
      'refuses %j',
      (queryTimeout) => {
        expect(() => createSqliteDb({ queryTimeout })).toThrow(
          /Invalid database setting "queryTimeout": expected a positive number of milliseconds/
        );
      }
    );

    it.each([
      ['5000', 'received "5000"'],
      [Number.NaN, 'received NaN'],
      [Number.POSITIVE_INFINITY, 'received Infinity'],
      [null, 'received null'],
    ])('reports %j as %s', (queryTimeout, message) => {
      expect(() => createSqliteDb({ queryTimeout })).toThrow(message);
    });

    it('accepts a positive number', () => {
      db = createSqliteDb({ queryTimeout: 5000 });

      expect(db.config.settings.queryTimeout).toBe(5000);
    });
  });

  describe('on sqlite, which cannot cancel queries', () => {
    it('is ignored, so raw and query builder queries still run', async () => {
      db = createSqliteDb({ queryTimeout: 50 });
      await db.init({ models: [itemModel] });

      await createTestSql(db).createTable('items', ['id', ['name', 'string']]);
      const execute = vi.spyOn(db.connection, 'execute');

      await db.queryBuilder(ITEM_UID).insert({ name: 'first' }).execute();
      const rows = await db.queryBuilder(ITEM_UID).select('*').execute();

      expect(rows).toEqual([{ id: 1, name: 'first' }]);
      expect(execute).toHaveBeenCalledTimes(2);
      for (const [, options] of execute.mock.calls) {
        expect(options?.timeout).toBeUndefined();
      }
      await expect(db.execute('select 1 as one', { timeout: 1 })).resolves.toMatchObject({
        rows: [{ one: 1 }],
      });
    });
  });

  describe('withTimeout', () => {
    const later = <T>(value: T, ms: number) =>
      new Promise<T>((resolve) => {
        setTimeout(() => resolve(value), ms);
      });

    it('returns the result of a statement that finishes in time, without cancelling it', async () => {
      const cancel = vi.fn(async () => {});

      await expect(withTimeout(() => later('done', 5), 500, cancel, 'select 1')).resolves.toBe(
        'done'
      );
      expect(cancel).not.toHaveBeenCalled();
    });

    it('cancels a statement that runs too long and rejects with a QueryTimeoutError', async () => {
      const cancel = vi.fn(async () => {});

      const error = await withTimeout(() => later('done', 500), 20, cancel, 'select slow()').catch(
        (e: unknown) => e
      );

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(error).toBeInstanceOf(QueryTimeoutError);
      expect(error).toMatchObject({ timeout: 20, sql: 'select slow()' });
      expect((error as Error).message).toBe(
        'Defined query timeout of 20ms exceeded when running query.'
      );
    });

    it('still rejects with a QueryTimeoutError when the cancellation fails', async () => {
      const cancel = vi.fn(async () => {
        throw new Error('cannot cancel');
      });

      await expect(
        withTimeout(() => later('done', 500), 20, cancel, 'select slow()')
      ).rejects.toBeInstanceOf(QueryTimeoutError);
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('reports the timeout when the cancelled statement fails before the cancellation settles', async () => {
      let failStatement: (error: Error) => void = () => undefined;
      const statement = new Promise<string>((_, reject) => {
        failStatement = reject;
      });
      const cancel = vi.fn(async () => {
        // the database stops the statement, then the cancelling connection closes
        failStatement(new Error('canceling statement due to user request'));
        await later(undefined, 50);
      });

      await expect(
        withTimeout(() => statement, 20, cancel, 'select slow()')
      ).rejects.toBeInstanceOf(QueryTimeoutError);
    });

    it('reports the timeout when the cancelled statement ends normally before the cancellation settles', async () => {
      let endStatement: (value: string) => void = () => undefined;
      const statement = new Promise<string>((resolve) => {
        endStatement = resolve;
      });
      const cancel = vi.fn(async () => {
        // MySQL's SLEEP() returns 1 when its query is killed
        endStatement('interrupted');
        await later(undefined, 50);
      });

      await expect(
        withTimeout(() => statement, 20, cancel, 'select slow()')
      ).rejects.toBeInstanceOf(QueryTimeoutError);
    });

    it('leaves the statement alone when no timeout is configured', async () => {
      const cancel = vi.fn(async () => {});

      await expect(
        withTimeout(() => later('done', 30), undefined, cancel, 'select 1')
      ).resolves.toBe('done');
      expect(cancel).not.toHaveBeenCalled();
    });
  });

  // Run against real servers when they are configured, e.g.
  // TEST_POSTGRES_URL=postgres://strapi:strapi@localhost:5432/strapi
  // TEST_MYSQL_URL=mysql://strapi:strapi@localhost:3306/strapi
  describe.each([
    { client: 'postgres', url: process.env.TEST_POSTGRES_URL, sleep: 'select pg_sleep(5)' },
    { client: 'mysql', url: process.env.TEST_MYSQL_URL, sleep: 'select sleep(5)' },
  ])('on $client, which cancels the statement', ({ client, url, sleep }) => {
    const tableName = `query_timeout_items_${process.pid}`;
    const model: Model = { ...itemModel, tableName };

    const createServerDb = () =>
      new Database({
        // a single connection: the next statement only runs once the database stopped the slow one
        connection: { client, connection: url, pool: { min: 0, max: 1 } },
        settings: { migrations: { dir: os.tmpdir() }, queryTimeout: 200 },
        logger: silentLogger,
      });

    it.skipIf(!url)(
      'cancels a statement that runs too long, even when the pool is full',
      async () => {
        db = createServerDb();
        await db.init({ models: [model] });

        const started = Date.now();
        const error = await db.execute(sleep, { timeout: 200 }).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(QueryTimeoutError);
        const { rows } = await db.execute<{ one: unknown }>('select 1 as one');
        expect(rows.map((row) => Number(row.one))).toEqual([1]);
        expect(Date.now() - started).toBeLessThan(4000);
        expect(db.connection.poolState()).toMatchObject({ used: 0 });
      }
    );

    it.skipIf(!url)('applies settings.queryTimeout to query builder statements', async () => {
      db = createServerDb();
      await db.init({ models: [model] });
      const testSql = createTestSql(db);

      await testSql.dropTable(tableName, { ifExists: true });
      await testSql.createTable(tableName, ['id', ['name', 'string']]);

      try {
        const execute = vi.spyOn(db.connection, 'execute');

        await db.queryBuilder(ITEM_UID).insert({ name: 'first' }).execute();
        const rows = await db.queryBuilder(ITEM_UID).select(['name']).execute();

        expect(rows).toEqual([{ name: 'first' }]);
        expect(execute).toHaveBeenCalledTimes(2);
        for (const [, options] of execute.mock.calls) {
          expect(options).toEqual({ timeout: 200 });
        }
      } finally {
        await testSql.dropTable(tableName);
      }
    });
  });
});
