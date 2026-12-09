/* -------------------------------------------------------------------------------------------------
 * testInTransaction
 * -----------------------------------------------------------------------------------------------*/

/**
 * Thrown at the end of a successful test to force the Strapi `transaction` catch path
 * (single `rollback()`) and avoid a second `commit()` on an already-rolled-back Knex
 * transactor. See `test-in-transaction-strapi-db.md`.
 */
const testInTransactionRollback = Symbol('testInTransaction.rollback');

export const wrapInTransaction = (test) => {
  return async (...args) => {
    try {
      await strapi.db.transaction(async ({ trx }) => {
        await test(trx, ...args);
        // Do not `await rollback()` and return: Strapi's transaction() always calls
        // `commit()` on successful return, which double-finalises the transactor
        // (hang / "Transaction query already complete").
        throw testInTransactionRollback;
      });
    } catch (e) {
      if (e === testInTransactionRollback) {
        return;
      }
      throw e;
    }
  };
};

/**
 * Resets the database by rolling back a transaction after each test.
 *
 * See `test-in-transaction-strapi-db.md` for how this interacts with `strapi.db.transaction`.
 *
 * NOTE: Alternatively, use `setupDatabaseReset()` which is slower but avoids async work
 * that runs after the test's transaction context has closed.
 */
export const testInTransaction = (...args: Parameters<jest.It>) => {
  if (args.length > 1) {
    return it(
      args[0], // name
      wrapInTransaction(args[1]), // fn
      args[2] // timeout
    );
  }
  return it(...args);
};

testInTransaction.skip = it.skip as jest.It['skip'];
testInTransaction.only = it.only as jest.It['only'];
testInTransaction.todo = it.todo as jest.It['todo'];
testInTransaction.each = it.each as jest.It['each'];
