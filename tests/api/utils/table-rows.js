'use strict';

const { sql } = require('@strapi/database');

/**
 * Plain-SQL helpers for tests that read or write a table directly, by its physical name, and
 * assert on raw rows (column names and values as the driver returns them).
 *
 * `where` is an object of column → value: equality, `null` → `IS NULL`, an array → `IN (...)`
 * (an empty array matches nothing).
 *
 * Statements run on `trx` when given, else on the transaction of the current context, if any,
 * else on the pool (see `db.execute`).
 */

/**
 * @param {Record<string, unknown>} [where]
 */
const whereClause = (where = {}) => {
  const conditions = Object.entries(where).map(([column, value]) => {
    if (value === undefined) {
      throw new Error(`Undefined value for column "${column}" in where`);
    }

    if (value === null) {
      return sql`${sql.identifier(column)} is null`;
    }

    if (Array.isArray(value)) {
      return value.length === 0 ? sql`1 = 0` : sql`${sql.identifier(column)} in ${value}`;
    }

    return sql`${sql.identifier(column)} = ${value}`;
  });

  return conditions.length === 0 ? sql`` : sql` where ${sql.join(conditions, sql` and `)}`;
};

/**
 * @param {import('@strapi/database').Database} db
 * @param {string} table
 * @param {Record<string, unknown>} [where]
 * @param {{ columns?: string[], orderBy?: string, trx?: import('@strapi/database').Transaction }} [options]
 */
const selectRows = async (db, table, where = {}, { columns, orderBy, trx } = {}) => {
  const select = columns
    ? sql.join(
        columns.map((column) => sql.identifier(column)),
        sql`, `
      )
    : sql`*`;
  const order = orderBy ? sql` order by ${sql.identifier(orderBy)}` : sql``;

  const { rows } = await (trx ?? db).execute(
    sql`select ${select} from ${db.table(table)}${whereClause(where)}${order}`
  );
  return rows;
};

/**
 * @param {import('@strapi/database').Database} db
 * @param {string} table
 * @param {Record<string, unknown>} [where]
 */
const countRows = async (db, table, where = {}) => {
  const { rows } = await db.execute(
    sql`select count(*) as ${sql.identifier('count')} from ${db.table(table)}${whereClause(where)}`
  );
  return Number(rows[0].count);
};

/**
 * @param {import('@strapi/database').Database} db
 * @param {string} table
 * @param {Record<string, unknown> | Record<string, unknown>[]} rowOrRows
 */
const insertRows = async (db, table, rowOrRows) => {
  const rows = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
  if (rows.length === 0) {
    return;
  }

  const columns = Object.keys(rows[0]);
  const values = rows.map(
    (row) =>
      sql`(${sql.join(
        columns.map((column) => sql`${row[column] ?? null}`),
        sql`, `
      )})`
  );

  await db.execute(
    sql`insert into ${db.table(table)} (${sql.join(
      columns.map((column) => sql.identifier(column)),
      sql`, `
    )}) values ${sql.join(values, sql`, `)}`
  );
};

/**
 * @param {import('@strapi/database').Database} db
 * @param {string} table
 * @param {Record<string, unknown>} where
 * @param {Record<string, unknown>} values
 */
const updateRows = async (db, table, where, values) => {
  const assignments = Object.entries(values).map(
    ([column, value]) => sql`${sql.identifier(column)} = ${value ?? null}`
  );

  const { affectedRows } = await db.execute(
    sql`update ${db.table(table)} set ${sql.join(assignments, sql`, `)}${whereClause(where)}`
  );
  return affectedRows;
};

/**
 * @param {import('@strapi/database').Database} db
 * @param {string} table
 * @param {Record<string, unknown>} [where]
 */
const deleteRows = async (db, table, where = {}) => {
  const { affectedRows } = await db.execute(
    sql`delete from ${db.table(table)}${whereClause(where)}`
  );
  return affectedRows;
};

module.exports = { whereClause, selectRows, countRows, insertRows, updateRows, deleteRows };
