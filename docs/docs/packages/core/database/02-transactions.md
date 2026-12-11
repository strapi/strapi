---
title: Transactions
description: Conceptual guide to transactions in Strapi
---

:::caution
This is an experimental feature and is subject to change in future versions.
:::

An API to wrap a set of operations in a transaction that ensures the integrity of data.

## What are transactions

Transactions are a set of operations that are executed together as a single unit. If any of the operations fail, the entire transaction fails and the data is rolled back to its previous state. If all operations succeed, the transaction is committed and the data is permanently saved to the database.

## Usage

Transactions are handled by passing a handler function into `strapi.db.transaction`:

```js
await strapi.db.transaction(async ({ trx, rollback, commit, onCommit, onRollback }) => {
  // It will implicitly use the transaction
  await strapi.db.create();
  await strapi.db.create();
});
```

After the transaction handler is executed, the transaction is committed if all operations succeed. If any of the operations throws, the transaction is rolled back and the data is restored to its previous state.

`onCommit` and `onRollback` callbacks run after the outermost transaction commits or rolls back. `strapi.db.transaction` does not wait for them to finish, so a write stays as fast as the database commit. Each callback runs synchronously up to its first `await` before the call resolves, and the rest of it runs after. Callbacks from the same commit or rollback run together. On the outermost transaction, a failing callback is logged, the others still run, and a rollback-callback error does not replace the error that caused the rollback. A commit-callback error does not roll the commit back.

`db.destroy()` waits up to 10 seconds for hooks that belong to that database, then closes the connection pool. Hooks still running at the deadline are left running. Another database in the same process does not wait for them.

Knex resolves `commit()` even when the database rejects `COMMIT`. The rejection is on the transactor's `executionPromise`. `transactionCtx.commit` waits for it, so `strapi.db.transaction` rejects with the database's error and the `onCommit` callbacks do not run. The `onRollback` callbacks do not run either, because the transactor is already complete. A deadlock raised by the `COMMIT` (MySQL errno 1213) is retried by the relation-update loop in `entity-manager` only when `entityManager.update()` runs outside another transaction. Document Service writes run inside a transaction, so their `COMMIT` is not retried. The savepoint path reads this error from `executionPromise` and the transactor's `query-error` event.

:::note
Every `strapi.db.query` operation performed in a transaction block will implicitly use the transaction.
:::

### Transaction handler properties

The handler function receives an object with the following properties:

| Property     | Description                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------- |
| `trx`        | The transaction object. It can be used to perform knex queries within the transaction.      |
| `commit`     | Function to commit the transaction.                                                         |
| `rollback`   | Function to rollback the transaction.                                                       |
| `onCommit`   | Function to register a callback that will be executed after the transaction is committed.   |
| `onRollback` | Function to register a callback that will be executed after the transaction is rolled back. |

### Nested transactions

Transactions can be nested. When a transaction is nested, the inner transaction is committed or rolled back when the outer transaction is committed or rolled back.

```js
await strapi.db.transaction(async () => {
  // It will implicitly use the transaction
  await strapi.db.create();

  // Nested transactions will implicitly use the outer transaction
  await strapi.db.transaction(async ({}) => {
    await strapi.db.create();
  });
});
```

A nested transaction has no savepoint of its own: an error inside it that is caught in the outer transaction does not undo the writes it made before the error. Run that work in `strapi.db.savepoint` (see below) when a caller catches its errors.

Document service writes (`create`, `update`, `delete`, `clone`, `publish`, `unpublish`, `discardDraft`) do this for you: called inside a transaction, each one runs in a savepoint. A publish that throws after it deleted the old published version restores it, even when the caller catches the error and the outer transaction commits. Reads (`findOne`, `findMany`, `findFirst`, `count`) join the transaction without a savepoint.

Two limits apply:

- The savepoint wraps the repository method only. Writes a document middleware makes after it, such as the i18n locale sync or the custom-order position sync, are not undone when the write fails and the caller catches the error.
- Rolling back to a savepoint undoes every query run on the transaction since the savepoint was created, including queries of other calls running concurrently on the same transaction. With `Promise.allSettled([publish(a), update(b)])` inside `strapi.db.transaction`, a failed publish also undoes the update, although its promise resolved. Run the writes of one transaction one after another.

### Savepoints

To undo only part of a transaction, run it in `strapi.db.savepoint`. If the callback throws, its writes are rolled back, the `onCommit` callbacks registered inside it are dropped (its `onRollback` callbacks run), and the error is rethrown; the transaction stays usable, on Postgres also after a database error. Those `onRollback` callbacks run one after another. A callback that throws replaces the error `savepoint` rethrows, and the callbacks after it do not run. On MySQL, a deadlock rolls back the whole transaction, not just the savepoint. If it resolves, its writes and callbacks join the transaction. It throws outside a transaction.

If the database rejects releasing the savepoint or rolling back to it, typically because it already rolled back the whole transaction (a MySQL deadlock, or a lock wait timeout with `innodb_rollback_on_timeout`), `savepoint` throws a `SavepointError` (`errors.SavepointError` from `@strapi/database`), after running the savepoint's `onRollback` callbacks. Its `cause` is the database's error, and `details.error` what the callback threw, if it threw. Knex itself resolves a savepoint's `commit()`/`rollback()` in that case: only the transactor's `executionPromise` rejects, and on MySQL not even that for a savepoint that no longer exists (`ER_SP_DOES_NOT_EXIST`), which knex takes for an implicit commit by DDL and only logs as `Transaction was implicitly committed`. `savepoint` reads the error from the transactor's `query-error` event instead. Without this, the caller would go on as if the savepoint had ended, on MySQL outside any transaction. Don't catch it to carry on: let the transaction fail with it.

```js
await strapi.db.transaction(async () => {
  for (const entry of entries) {
    try {
      await strapi.db.savepoint(() =>
        strapi.documents(uid).publish({ documentId: entry.documentId })
      );
    } catch {
      // Only this entry's writes are rolled back, the others stay
    }
  }
});
```

### onCommit and onRollback

The `onCommit` and `onRollback` hooks can be used to execute code after the transaction is committed or rolled back.

```js
await strapi.db.transaction(async ({ onCommit, onRollback }) => {
  // It will implicitly use the transaction
  await strapi.db.create();
  await strapi.db.create();

  onCommit(() => {
    // This will be executed after the transaction is committed
  });

  onRollback(() => {
    // This will be executed after the transaction is rolled back
  });
});
```

### Using knex queries

Transactions can also be used with knex queries, but in those cases `.transacting(trx)` must be explicitly called.

```js
await strapi.db.transaction(async ({ trx, rollback, commit }) => {
  await knex('users').where('id', 1).update({ name: 'foo' }).transacting(trx);
});
```

With `strapi.db.queryBuilder(uid).transacting(trx)`, `execute()` runs the main query on `trx` only outside a `strapi.db.transaction` block. Inside one, `execute()` runs on the block's transaction and ignores `.transacting(trx)`. `stream()` does not read the block's transaction for its main query: it uses `trx` when `.transacting(trx)` is called, and a pool connection otherwise. A select that sorts on a relation attribute (a deep sort) is an exception: its wrapping query is built from `db.getConnection()`, so outside a block `execute()` runs it on a pool connection and ignores `.transacting(trx)`. Inside a block, `execute()` still runs the deep sort on the block's transaction. `stream()` runs it on a pool connection in either case. On SQLite the pool has a single connection, so a deep-sorted query outside a block waits for the connection that an open transaction holds and then fails with a pool timeout. `populate` queries do not inherit `.transacting(trx)`: they use the block's transaction inside a `strapi.db.transaction` block, and a pool connection outside one.

## When to use transactions

Transactions should be used when several database operations must succeed or fail together. For example, creating a user and the profile row that belongs to them. If creating the profile throws, the user insert is rolled back too.

A side effect that must not happen for a rolled-back write, such as a welcome email, does not belong in the handler. Register the email with `onCommit`. It is sent once, after the commit. The transaction call returns before that send finishes. If the handler fails, the email is not sent. If the email fails, the user row stays, because the commit has already happened.

## When not to use transactions

Transactions should not be used for operations that are not dependent on each other since it can result in performance penalties.

## Potential problems of transactions

Performing multiple operations within a transaction can lead to locking, which can block the execution of transactions from other processes until the original transaction is complete.

Furthermore, transactions can stall if they are not committed or rolled back appropriately.

For example, if a transaction is opened but there is a path in your code that does not close it, the transaction will be left open indefinitely and could cause instability until your server is restarted and the connection is forced to close. These issues can be difficult to debug, so use transactions with care in the cases they are necessary.
