import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import type { Core } from '@strapi/types';

import { Transaction, TransactionCallback } from '../types/utils';

/**
 * @deprecated Use `commit()` on the transaction. Settles with the commit like `commit()`, but
 * does not stop accepting work. Kept so existing callers of `utils.transaction` keep working.
 */
export const transactionCommit = Symbol('transactionCommit');

/** @deprecated Use `commit()` on the transaction. */
export type TransactionCommit = {
  [transactionCommit]: () => Promise<void>;
};

export const createTransaction = (
  strapi: Core.Strapi
): Transaction & { commit(): Promise<void> } & TransactionCommit => {
  const fns: { fn: TransactionCallback; uuid: string }[] = [];

  let done = false;
  let started = false;
  let rolledBack = false;
  let rollbackRequested = false;
  let failure: unknown;
  let resume: null | (() => void) = null;

  const e = new EventEmitter();

  const failPending = (error: unknown) => {
    if (failure) {
      return;
    }

    failure = error;
    done = true;

    const queued = fns.splice(0, fns.length);
    for (const item of queued) {
      e.emit(item.uuid, { error });
    }

    if (!started) {
      // A rollback requested before the start failed is settled here, so nothing is committed.
      if (rollbackRequested) {
        rolledBack = true;
      }
      e.emit('rollback_failed');
    }

    resume?.();
  };

  e.on('spawn', (uuid, cb) => {
    if (failure) {
      e.emit(uuid, { error: failure });
      return;
    }

    fns.push({ fn: cb, uuid });
    resume?.();
  });

  e.on('close', () => {
    e.removeAllListeners('rollback');
    e.removeAllListeners('spawn');

    done = true;
    resume?.();
  });

  const settled = strapi.db.transaction(async ({ trx, rollback }) => {
    started = true;

    const runRollback = async () => {
      e.removeAllListeners('close');
      e.removeAllListeners('spawn');

      try {
        await rollback();
        rolledBack = true;
        e.emit('rollback_completed');
      } catch {
        e.emit('rollback_failed');
      } finally {
        done = true;
        resume?.();
      }
    };

    if (rollbackRequested) {
      await runRollback();
      return;
    }

    e.once('rollback', runRollback);

    while (!done) {
      while (fns.length) {
        const item = fns.shift();

        if (item) {
          const { fn, uuid } = item;

          try {
            const res = await fn(trx);
            e.emit(uuid, { data: res });
          } catch (error) {
            e.emit(uuid, { error });
          }
        }
      }
      if (!done && !fns.length) {
        // eslint-disable-next-line @typescript-eslint/no-loop-func
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
      }
    }
  });

  // A commit failure must reject attach() as well, and commit() rejects with it.
  settled.catch((error) => {
    failPending(error);
  });

  const commit = (): Promise<void> => {
    e.emit('close');

    return Promise.resolve(settled).then(
      () => undefined,
      (error) => {
        // Nothing is committed after a successful rollback. A failed start was already reported by attach().
        if (rolledBack) {
          return undefined;
        }

        throw error;
      }
    );
  };

  return {
    async attach<T = undefined>(callback: TransactionCallback): Promise<T | undefined> {
      const uuid = randomUUID();

      return new Promise<T | undefined>((resolve, reject) => {
        e.once(uuid, ({ data, error }) => {
          if (error) {
            reject(error);
            return;
          }

          if (data) {
            resolve(data);
            return;
          }

          resolve(undefined);
        });

        e.emit('spawn', uuid, callback);
      });
    },

    end() {
      return e.emit('close');
    },

    commit,

    [transactionCommit]: (): Promise<void> => Promise.resolve(settled).then(() => undefined),

    rollback() {
      if (failure && !started) {
        rolledBack = true;
        return Promise.resolve(false);
      }

      // Already ended or rolled back: nothing is left to roll back.
      if (done) {
        return Promise.resolve(false);
      }

      rollbackRequested = true;
      return new Promise<boolean>((resolve) => {
        e.once('rollback_failed', () => resolve(false));
        e.once('rollback_completed', () => resolve(true));
        e.emit('rollback');
      });
    },
  };
};
