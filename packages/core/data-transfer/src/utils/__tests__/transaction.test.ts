import { createTransaction, transactionCommit } from '../transaction';

// Waits a full turn of the event loop, so any work scheduled with setImmediate has run.
const nextTurn = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

const databaseTransaction = (
  options: { commitError?: Error; rollback?: jest.Mock; commit?: jest.Mock } = {}
) => ({
  db: {
    async transaction(
      handler: (params: { trx: object; rollback: () => Promise<void> }) => Promise<void>
    ) {
      let rolledBack = false;

      await handler({
        trx: {},
        async rollback() {
          rolledBack = true;
          await (options.rollback ?? jest.fn().mockResolvedValue(undefined))();
        },
      });

      // A rolled-back transaction is never committed
      if (rolledBack) {
        return;
      }

      options.commit?.();

      if (options.commitError) {
        throw options.commitError;
      }
    },
  },
});

describe('createTransaction', () => {
  test('commit waits for the database transaction to settle', async () => {
    let settleTransaction: () => void = () => {};
    const transactionSettled = new Promise<void>((resolve) => {
      settleTransaction = resolve;
    });
    const strapi = {
      db: {
        async transaction(
          handler: (params: { trx: object; rollback: () => Promise<void> }) => void
        ) {
          await handler({ trx: {}, rollback: jest.fn().mockResolvedValue(undefined) });
          await transactionSettled;
        },
      },
    };

    const transaction = createTransaction(strapi as any);
    await transaction.attach(async () => undefined);

    let committed = false;
    const committing = transaction.commit().then(() => {
      committed = true;
    });

    await nextTurn();
    expect(committed).toBe(false);

    settleTransaction();
    await committing;
    expect(committed).toBe(true);
  });

  test('commit rejects when the database commit fails', async () => {
    const transaction = createTransaction(
      databaseTransaction({ commitError: new Error('commit failed') }) as any
    );
    await transaction.attach(async () => undefined);

    await expect(transaction.commit()).rejects.toThrow('commit failed');
  });

  test('rollback after a failed commit resolves instead of hanging', async () => {
    const transaction = createTransaction(
      databaseTransaction({ commitError: new Error('commit failed') }) as any
    );
    await transaction.attach(async () => undefined);
    await expect(transaction.commit()).rejects.toThrow('commit failed');

    await expect(transaction.rollback()).resolves.toBe(false);
  });

  test('rollback after a successful commit resolves instead of hanging', async () => {
    const transaction = createTransaction(databaseTransaction() as any);
    await transaction.attach(async () => undefined);
    await transaction.commit();

    await expect(transaction.rollback()).resolves.toBe(false);
  });

  test('rollback after commit before the database transaction starts resolves instead of hanging', async () => {
    let startTransaction: () => void = () => {};
    const transactionStarted = new Promise<void>((resolve) => {
      startTransaction = resolve;
    });
    const strapi = {
      db: {
        async transaction(
          handler: (params: { trx: object; rollback: () => Promise<void> }) => Promise<void>
        ) {
          await transactionStarted;
          await handler({ trx: {}, rollback: jest.fn().mockResolvedValue(undefined) });
        },
      },
    };

    const transaction = createTransaction(strapi as any);
    const committing = transaction.commit();
    const rollingBack = transaction.rollback();

    startTransaction();
    await committing;

    const settled = await Promise.race([
      rollingBack.then((result) => ({ done: true, result })),
      nextTurn().then(() => ({ done: false, result: null })),
    ]);

    expect(settled).toEqual({ done: true, result: false });
  });

  test('rollback before the database transaction starts runs rollback on start and prevents commit', async () => {
    let startTransaction: () => void = () => {};
    const transactionStarted = new Promise<void>((resolve) => {
      startTransaction = resolve;
    });
    const rollback = jest.fn().mockResolvedValue(undefined);
    const commit = jest.fn();
    const strapi = {
      db: {
        async transaction(
          handler: (params: { trx: object; rollback: () => Promise<void> }) => Promise<void>
        ) {
          await transactionStarted;

          let rolledBack = false;

          await handler({
            trx: {},
            async rollback() {
              rolledBack = true;
              await rollback();
            },
          });

          if (!rolledBack) {
            commit();
          }
        },
      },
    };

    const transaction = createTransaction(strapi as any);
    const rollingBack = transaction.rollback();

    startTransaction();

    await expect(rollingBack).resolves.toBe(true);
    await expect(transaction.commit()).resolves.toBeUndefined();
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  });

  test('commit resolves when the rollback was requested before a failed start', async () => {
    const strapi = {
      db: {
        async transaction() {
          await nextTurn();
          throw new Error('pool is closed');
        },
      },
    };

    const transaction = createTransaction(strapi as any);
    await expect(transaction.rollback()).resolves.toBe(false);
    await expect(transaction.commit()).resolves.toBeUndefined();
  });

  test('commit does not swallow a settled rejection after a failed rollback', async () => {
    const strapi = {
      db: {
        async transaction(
          handler: (params: { trx: object; rollback: () => Promise<void> }) => Promise<void>
        ) {
          await handler({
            trx: {},
            rollback: jest.fn().mockRejectedValue(new Error('rollback failed')),
          });
          throw new Error('commit after failed rollback');
        },
      },
    };

    const transaction = createTransaction(strapi as any);
    await transaction.attach(async () => undefined);
    await expect(transaction.rollback()).resolves.toBe(false);
    await expect(transaction.commit()).rejects.toThrow('commit after failed rollback');
  });

  test('commit after a rollback resolves without committing', async () => {
    const rollback = jest.fn().mockResolvedValue(undefined);
    const commit = jest.fn();
    const transaction = createTransaction(databaseTransaction({ rollback, commit }) as any);
    await transaction.attach(async () => undefined);

    await expect(transaction.rollback()).resolves.toBe(true);
    await expect(transaction.commit()).resolves.toBeUndefined();
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  });

  test('commit after a failed start resolves once the start failure is rolled back', async () => {
    const strapi = {
      db: {
        transaction: () => Promise.reject(new Error('pool is closed')),
      },
    };

    const transaction = createTransaction(strapi as any);

    await expect(transaction.attach(async () => 'ran')).rejects.toThrow('pool is closed');
    await expect(transaction.rollback()).resolves.toBe(false);
    await expect(transaction.commit()).resolves.toBeUndefined();
  });

  test('end signals the loop and returns a boolean without waiting for the commit', async () => {
    const transaction = createTransaction(databaseTransaction() as any);
    await transaction.attach(async () => undefined);

    expect(transaction.end()).toBe(true);
  });

  test('the transactionCommit symbol settles with the commit without ending the transaction', async () => {
    const commit = jest.fn();
    const transaction = createTransaction(databaseTransaction({ commit }) as any);
    await transaction.attach(async () => undefined);

    const committed = transaction[transactionCommit]();
    let settled = false;
    committed.then(() => {
      settled = true;
    });

    // Reading the symbol does not stop the transaction: it still accepts work and has not settled
    await expect(transaction.attach(async () => 'still open')).resolves.toBe('still open');
    await nextTurn();
    expect(settled).toBe(false);

    transaction.end();
    await expect(committed).resolves.toBeUndefined();
    expect(commit).toHaveBeenCalledTimes(1);
  });

  test('attach resolves with the callback result', async () => {
    const transaction = createTransaction(databaseTransaction() as any);

    await expect(transaction.attach(async () => ({ id: 1 }))).resolves.toEqual({ id: 1 });
    await transaction.commit();
  });

  test('attach rejects when the database transaction fails to start', async () => {
    const strapi = {
      db: {
        transaction: () => Promise.reject(new Error('pool is closed')),
      },
    };

    const transaction = createTransaction(strapi as any);

    await expect(transaction.attach(async () => 'ran')).rejects.toThrow('pool is closed');
    await expect(transaction.attach(async () => 'again')).rejects.toThrow('pool is closed');
    await expect(transaction.rollback()).resolves.toBe(false);
  });
});
