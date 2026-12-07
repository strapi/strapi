/**
 * The transaction object of the Drizzle engine, as `db.transaction()` hands it out.
 *
 * It is a Knex transaction opened on the connection of a Drizzle transaction (see
 * `knex-bridge.ts`), so code written for the Knex engine (`trx(table)`, `.transacting(trx)`)
 * keeps running inside it, with the Drizzle database of the transaction on `db`:
 *
 * - `commit()` / `rollback()` end the Knex transaction (no SQL) and then the Drizzle one.
 * - `transaction()` opens a savepoint: Knex sends `SAVEPOINT` on the shared connection, so
 *   Drizzle queries made through `db` run inside it too.
 *
 * The transaction context calls only these Knex transaction methods, so it runs unchanged on
 * either engine.
 */
import type { Knex } from 'knex';

import type { OrmTransaction } from './connection';

export type DrizzleTransactor = Knex.Transaction & { db: OrmTransaction['db'] };

type Overrides = Partial<Record<'commit' | 'rollback', (arg?: unknown) => Promise<void>>>;

/**
 * The Knex transaction, with the Drizzle database on `db`, and savepoints that carry it too.
 * Knex defines its transaction methods read-only, hence the proxy.
 */
const withDb = (
  trx: Knex.Transaction,
  db: OrmTransaction['db'],
  overrides: Overrides = {}
): DrizzleTransactor => {
  const openSavepoint = (...args: any[]) => {
    const result = (trx.transaction as (...a: any[]) => any)(...args);
    // without a callback, Knex resolves with the savepoint's transaction
    return args.length === 0 || args[0] === undefined
      ? result.then((savepoint: Knex.Transaction) => withDb(savepoint, db))
      : result;
  };

  return new Proxy(trx, {
    get(target, property, receiver) {
      if (property === 'db') {
        return db;
      }
      if (property === 'transaction' || property === 'savepoint') {
        return openSavepoint;
      }
      if (typeof property === 'string' && property in overrides) {
        return overrides[property as keyof Overrides];
      }
      return Reflect.get(target, property, receiver);
    },
  }) as DrizzleTransactor;
};

export const toTransactor = (orm: OrmTransaction, knexTrx: Knex.Transaction): DrizzleTransactor =>
  withDb(knexTrx, orm.db, {
    async commit(value?: unknown) {
      await knexTrx.commit(value);
      await orm.commit();
    },
    async rollback() {
      await knexTrx.rollback();
      await orm.rollback();
    },
  });
