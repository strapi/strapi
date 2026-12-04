import { sql } from '@strapi/database';
import profile from 'api-tests/profile';

/* -------------------------------------------------------------------------------------------------
 * setupDatabaseReset
 * -----------------------------------------------------------------------------------------------*/

// Store initial database state for reset
let initialTestData = {};
let isTestDataCaptured = false;
let allTableNames = [];

/**
 * Tables that SQL run since the last reset may have written to.
 *
 * Every statement Strapi runs, in a transaction or not, emits a `query` event on `strapi.db.connection`, and a write names its
 * table right after its verb. A statement that is neither a read nor a write whose table this
 * can read marks every table dirty, so SQL this does not understand costs a full reset, not a
 * leak into the next test.
 */
const READ_ONLY_STATEMENT =
  /^\s*(select|pragma|begin|commit|rollback|savepoint|release|show|explain)\b/i;
const WRITE_STATEMENT =
  /^\s*(?:insert(?:\s+or\s+\w+)?\s+into|update|delete\s+from|replace\s+into)\s+(?:[`"]?\w+[`"]?\.)?[`"]?(\w+)[`"]?/i;

const DELETE_STATEMENT = /^\s*(?:delete|replace|insert\s+or\s+replace)\b/i;
const CHANGED_ON_DELETE = /^(?:cascade|set null|set default)$/i;

const dirtyTables = new Set<string>();
let everyTableDirty = false;

/**
 * For each table, the tables whose foreign keys to it delete or change rows when a row of it is
 * deleted. Strapi's link tables reference their entries with ON DELETE CASCADE, so deleting an
 * entry also deletes link rows in tables the statement doesn't name.
 */
const deleteCascades = new Map<string, string[]>();

const markDeletedFrom = (tableName: string, seen = new Set<string>()) => {
  if (seen.has(tableName)) {
    return;
  }

  seen.add(tableName);
  dirtyTables.add(tableName);
  (deleteCascades.get(tableName) ?? []).forEach((referencing) =>
    markDeletedFrom(referencing, seen)
  );
};

const trackWrites = ({ sql }: { sql?: unknown }) => {
  if (typeof sql !== 'string' || READ_ONLY_STATEMENT.test(sql)) {
    return;
  }

  const match = WRITE_STATEMENT.exec(sql);

  if (!match) {
    everyTableDirty = true;
  } else if (DELETE_STATEMENT.test(sql)) {
    markDeletedFrom(match[1]);
  } else {
    dirtyTables.add(match[1]);
  }
};

/**
 * Capture the initial state of all database tables for later restoration
 */
async function captureInitialTestData() {
  if (isTestDataCaptured) return;

  initialTestData = {};

  // Use Strapi's built-in dialect system to get table names
  allTableNames = await strapi.db.dialect.schemaInspector.getTables();

  for (const tableName of allTableNames) {
    try {
      const { rows } = await strapi.db.execute(sql`select * from ${strapi.db.table(tableName)}`);
      initialTestData[tableName] = rows;
    } catch (error) {
      console.warn(`Could not capture data for table ${tableName}:`, error.message);
      initialTestData[tableName] = [];
    }
  }

  for (const tableName of allTableNames) {
    const foreignKeys = await strapi.db.dialect.schemaInspector.getForeignKeys(tableName);

    for (const { referencedTable, onDelete } of foreignKeys) {
      if (CHANGED_ON_DELETE.test(onDelete ?? '')) {
        deleteCascades.set(referencedTable, [
          ...(deleteCascades.get(referencedTable) ?? []),
          tableName,
        ]);
      }
    }
  }

  strapi.db.connection.on('query', trackWrites);
  isTestDataCaptured = true;
}

/**
 * mysql2 parses JSON columns into arrays and objects, which it cannot bind back as values:
 * serialize them for the INSERT. Postgres and SQLite read JSON columns as text.
 */
const rowsForMysqlInsert = (rows: Record<string, unknown>[]) =>
  rows.map((row) => {
    const copy: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(row)) {
      const isJson =
        Array.isArray(value) ||
        (typeof value === 'object' &&
          value !== null &&
          !(value instanceof Date) &&
          !Buffer.isBuffer(value));

      copy[key] = isJson ? JSON.stringify(value) : value;
    }

    return copy;
  });

const insertRows = async (tableName: string, rows: Record<string, unknown>[]) => {
  const columns = Object.keys(rows[0]);
  const batchSize = Math.max(1, Math.floor(900 / Math.max(columns.length, 1)));

  for (let i = 0; i < rows.length; i += batchSize) {
    const values = rows.slice(i, i + batchSize).map(
      (row) =>
        sql`(${sql.join(
          columns.map((column) => sql`${row[column] ?? null}`),
          sql`, `
        )})`
    );

    await strapi.db.execute(
      sql`insert into ${strapi.db.table(tableName)} (${sql.join(
        columns.map((column) => sql.identifier(column)),
        sql`, `
      )}) values ${sql.join(values, sql`, `)}`
    );
  }
};

/**
 * Restores the tables written to since the last reset. Restoring every table took about 1.4 s
 * on SQLite, most of it re-inserting rows no test had touched.
 */
async function resetTestDatabase() {
  const tablesToReset = everyTableDirty
    ? allTableNames
    : allTableNames.filter((tableName) => dirtyTables.has(tableName));

  if (tablesToReset.length === 0) {
    return;
  }

  // Use Strapi's built-in schema update mechanism to disable constraints (e.g. foreign key constraints)
  await strapi.db.dialect.startSchemaUpdate();
  const isMysql = strapi.db.connection.client === 'mysql';

  try {
    for (const tableName of tablesToReset) {
      try {
        // Clear the table
        await strapi.db.execute(sql`delete from ${strapi.db.table(tableName)}`);

        // Restore initial data if any
        const initialData = initialTestData[tableName];
        if (initialData && initialData.length > 0) {
          const rows = isMysql ? rowsForMysqlInsert(initialData) : initialData;
          await insertRows(tableName, rows);
        }
      } catch (error) {
        console.warn(`Could not reset table ${tableName}:`, error.message);
      }
    }
  } finally {
    // Always re-enable constraints
    await strapi.db.dialect.endSchemaUpdate();
    // The reset's own writes leave every table as captured.
    dirtyTables.clear();
    everyTableDirty = false;
  }
}

/**
 * Setup database reset for a test suite
 * Call this in your describe block to automatically reset after each test
 *
 * NOTE:
 * Only use sparingly where needed as the operation is slower than testInTransaction
 *
 * Only writes made through the global `strapi.db` are detected. A write through another
 * Strapi instance (for example one a builder or model helper boots) uses its own connection,
 * so its tables are not reset and its rows stay for the next test.
 */
export function setupDatabaseReset() {
  let isDataCaptured = false;

  beforeEach(async () => {
    if (!isDataCaptured) {
      await profile.timed('reset.capture', () => captureInitialTestData());
      isDataCaptured = true;
    }
  });

  afterEach(async () => {
    if (isDataCaptured) {
      await profile.timed('reset.restore', () => resetTestDatabase());
    }
  });
}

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
