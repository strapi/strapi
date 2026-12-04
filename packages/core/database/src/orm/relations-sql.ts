/**
 * The join table statements of the entity manager's relation code that its query builder can't
 * express (window functions, `UPDATE ... FROM`, subqueries on the same table), written with
 * Drizzle's `sql` for the Drizzle engine. They mirror the raw Knex statements next to them.
 */
import { sql, type SQL } from 'drizzle-orm';

import { resolveDb } from './query/query-builder';

import type { Database } from '..';
import type { ID } from '../types';

const col = (name: string) => sql.identifier(name);

const tableOf = (db: Database, name: string) => {
  const table = db.orm!.tables[name];
  if (!table) {
    throw new Error(`No table ${name}`);
  }
  return table as unknown as SQL;
};

const run = (db: Database, trx: unknown, query: SQL) => {
  const drizzle = resolveDb(db, trx);
  return db.orm!.dialect === 'sqlite' ? drizzle.run(query) : drizzle.execute(query);
};

const all = async <T>(db: Database, trx: unknown, query: SQL): Promise<T[]> => {
  const drizzle = resolveDb(db, trx);
  switch (db.orm!.dialect) {
    case 'sqlite':
      return drizzle.all(query);
    case 'mysql': {
      const [rows] = await drizzle.execute(query);
      return rows;
    }
    default:
      return (await drizzle.execute(query)).rows;
  }
};

/** `{ field: 'x' }` from a join table's `on` as SQL conditions */
const onConditions = (on: Record<string, unknown> | undefined): SQL[] =>
  Object.entries(on ?? {})
    .filter(([, value]) => typeof value !== 'function')
    .map(([column, value]) => sql`${col(column)} = ${value}`);

const and = (conditions: SQL[]) => sql.join(conditions, sql` AND `);

const inList = (column: string, values: unknown[]) =>
  values.length
    ? sql`${col(column)} IN (${sql.join(
        values.map((v) => sql`${v}`),
        sql`, `
      )})`
    : sql`1 = 0`;

/**
 * Ids of the rows of the same document as row `id` (every locale and version), or `[id]` for
 * tables without documents. Relations between rows of one document are never "stolen".
 */
export const documentSiblingIds = (db: Database, tableName: string, id: ID): SQL => {
  const meta = Array.from(db.metadata.values()).find(
    (model) => model.tableName === tableName && model.attributes.documentId
  );

  if (!meta) {
    return sql`${id}`;
  }

  const table = tableOf(db, tableName);
  // A derived table: MySQL refuses a subquery on the table a DELETE writes to
  return sql`SELECT ${col('id')} FROM (SELECT ${col('id')} FROM ${table} WHERE ${col('document_id')} IN (SELECT ${col('document_id')} FROM ${table} WHERE ${col('id')} = ${id})) AS siblings`;
};

export const deleteJoinRows = (db: Database, trx: unknown, joinTable: string, conditions: SQL[]) =>
  run(db, trx, sql`DELETE FROM ${tableOf(db, joinTable)} WHERE ${and(conditions)}`);

export const selectJoinColumn = (
  db: Database,
  trx: unknown,
  joinTable: string,
  column: string,
  conditions: SQL[]
) =>
  all<Record<string, unknown>>(
    db,
    trx,
    sql`SELECT ${col(column)} FROM ${tableOf(db, joinTable)} WHERE ${and(conditions)}`
  );

export const conditions = { col, inList, onConditions };

/**
 * Renumbers `orderColumn` to 1, 2, 3... within each `partitionColumn` value, for the rows
 * matching `where`.
 */
export const renumber = (
  db: Database,
  trx: unknown,
  options: { joinTable: string; orderColumn: string; partitionColumn: string; where: SQL }
) => {
  const { joinTable, orderColumn, partitionColumn, where } = options;
  const table = tableOf(db, joinTable);
  const ranked = sql`SELECT ${col('id')}, ROW_NUMBER() OVER (PARTITION BY ${col(partitionColumn)} ORDER BY ${col(orderColumn)}) AS src_order FROM ${table} WHERE ${where}`;

  if (db.orm!.dialect === 'mysql') {
    return run(
      db,
      trx,
      sql`UPDATE ${table} AS a, (${ranked}) AS b SET a.${col(orderColumn)} = b.src_order WHERE b.id = a.id`
    );
  }

  return run(
    db,
    trx,
    sql`UPDATE ${table} AS a SET ${col(orderColumn)} = b.src_order FROM (${ranked}) AS b WHERE b.id = a.id`
  );
};

/** The highest `orderColumn` per `groupColumn` value, for the given values */
export const maxOrderBy = async (
  db: Database,
  trx: unknown,
  options: {
    joinTable: string;
    groupColumn: string;
    orderColumn: string;
    values: unknown[];
    on?: Record<string, unknown>;
  }
): Promise<Record<string, number>> => {
  const { joinTable, groupColumn, orderColumn, values, on } = options;
  const rows = await all<Record<string, unknown>>(
    db,
    trx,
    sql`SELECT ${col(groupColumn)} AS grp, MAX(${col(orderColumn)}) AS max FROM ${tableOf(db, joinTable)} WHERE ${and([inList(groupColumn, values), ...onConditions(on)])} GROUP BY ${col(groupColumn)}`
  );

  return Object.fromEntries(rows.map((row) => [String(row.grp), Number(row.max)]));
};

/** MySQL's `auto_increment_increment` */
export const readAutoIncrementStep = async (db: Database, trx: unknown) => {
  const [row] = await all<{ step: unknown }>(
    db,
    trx,
    sql`SELECT @@auto_increment_increment AS step`
  );
  return Number(row?.step ?? 1);
};
