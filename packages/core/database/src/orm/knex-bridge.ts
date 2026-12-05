/**
 * Knex on the Drizzle engine's connections (deprecated).
 *
 * `db.connection` stays a Knex instance, and code written for the Knex engine passes the
 * transaction it gets from `db.transaction()` to Knex (`trx(table)`, `.transacting(trx)`,
 * `trx.raw`). On the Drizzle engine that transaction is a Knex transaction opened on the
 * connection the Drizzle transaction holds, so Knex queries run inside the Drizzle transaction:
 *
 * - Drizzle sends `BEGIN`, `COMMIT` and `ROLLBACK`. The connection given to Knex skips those
 *   statements, and passes everything else, savepoints included, to the driver.
 * - On SQLite, Knex's own pool also uses the Drizzle connection, and its queries outside a
 *   transaction wait for the connection lock, like Drizzle's.
 */
import type { Knex } from 'knex';

import type { OrmDialect } from './tables';

const TRANSACTION_CONTROL = /^\s*(BEGIN|COMMIT|ROLLBACK)\b\s*;?\s*$/i;

const isTransactionControl = (query: unknown) => {
  const text = typeof query === 'string' ? query : (query as { text?: string; sql?: string })?.text;
  const sqlText = text ?? (query as { sql?: string })?.sql;
  return typeof sqlText === 'string' && TRANSACTION_CONTROL.test(sqlText);
};

/** A statement that does nothing, for better-sqlite3 */
const noopStatement = {
  reader: false,
  safeIntegers() {
    return this;
  },
  run: () => ({ changes: 0, lastInsertRowid: 0 }),
  all: () => [],
};

/**
 * The driver connection of a Drizzle transaction, as Knex should see it: everything but the
 * transaction control statements reaches the driver.
 */
export const transactionConnection = (dialect: OrmDialect, connection: any): unknown => {
  const intercept = (name: string, value: (...args: any[]) => unknown) => {
    switch (dialect) {
      case 'sqlite':
        return name === 'prepare'
          ? (query: string) => (isTransactionControl(query) ? noopStatement : value(query))
          : value;
      case 'postgres':
        return name === 'query'
          ? (config: unknown, ...rest: any[]) => {
              if (!isTransactionControl(config)) {
                return value(config, ...rest);
              }
              const response = { rows: [], fields: [], rowCount: 0, command: 'BEGIN' };
              const callback = rest.find((arg) => typeof arg === 'function');
              return callback ? callback(null, response) : Promise.resolve(response);
            }
          : value;
      case 'mysql':
        return name === 'query'
          ? (options: unknown, ...rest: any[]) => {
              if (!isTransactionControl(options)) {
                return value(options, ...rest);
              }
              const callback = rest.find((arg) => typeof arg === 'function');
              return callback?.(null, { affectedRows: 0 }, undefined);
            }
          : value;
      default:
        return value;
    }
  };

  return new Proxy(connection, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') {
        return value;
      }
      return intercept(String(property), value.bind(target));
    },
  });
};

/** Opens a Knex transaction on the connection of a Drizzle transaction */
export const openKnexTransaction = (
  knex: Knex,
  dialect: OrmDialect,
  connection: unknown
): Promise<Knex.Transaction> =>
  knex.transaction({
    connection: transactionConnection(dialect, connection),
    // Strapi rolls back without a reason; that must not reject the transaction's promise
    doNotRejectOnRollback: true,
  } as any);

/**
 * Points Knex's SQLite pool at the Drizzle engine's connection. Knex queries outside a
 * transaction then wait for `lock`, as Drizzle's do. A Knex transaction is not locked as a whole:
 * only migrations open one, during startup.
 */
export const shareSqliteConnection = async (
  knex: Knex,
  raw: unknown,
  lock: { run<T>(fn: () => T | Promise<T>): Promise<T> }
) => {
  const client = knex.client as any;

  await client.destroy();
  client.acquireRawConnection = async () => raw;
  client.destroyRawConnection = async () => {};
  client.initializePool(client.config);

  const query = client._query.bind(client);
  client._query = (connection: unknown, obj: unknown) => lock.run(() => query(connection, obj));
};
