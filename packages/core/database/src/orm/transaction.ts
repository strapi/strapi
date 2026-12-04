/**
 * Presents a Drizzle transaction with the methods Strapi's transaction context calls on a Knex
 * transaction (`commit`, `rollback`, `isCompleted`, `transaction()` for a savepoint), so the
 * context (ALS store, savepoints, commit and rollback hooks) runs unchanged on either engine.
 *
 * The Drizzle database of the transaction is on `db`; the Drizzle query builder reads it.
 */
import type { OrmTransaction } from './connection';

export interface DrizzleTransactor {
  db: OrmTransaction['db'];
  isCompleted(): boolean;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  transaction(): Promise<DrizzleTransactor>;
  on(event: string, listener: unknown): void;
  off(event: string, listener: unknown): void;
  executionPromise: Promise<void>;
}

export const toTransactor = (trx: OrmTransaction): DrizzleTransactor => {
  let completed = false;

  const end = async (fn: () => Promise<void>) => {
    if (completed) {
      return;
    }
    completed = true;
    await fn();
  };

  return {
    db: trx.db,
    isCompleted: () => completed,
    commit: () => end(() => trx.commit()),
    rollback: () => end(() => trx.rollback()),
    transaction: async () => toTransactor(await trx.savepoint()),
    // Errors of a savepoint's release or rollback reject `commit()` / `rollback()` directly
    on() {},
    off() {},
    executionPromise: Promise.resolve(),
  };
};

export const isDrizzleTransactor = (value: unknown): value is DrizzleTransactor =>
  value != null && typeof value === 'object' && 'db' in value && 'isCompleted' in value;
