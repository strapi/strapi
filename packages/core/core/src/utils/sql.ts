import { isSQLQuery, sql } from '@strapi/database';
import type { Database, Executor } from '@strapi/database';

/**
 * Small helpers to write the raw SQL statements of core (join table copies, migrations) with the
 * `sql` tag of `@strapi/database`. Values are always bound as parameters.
 */

export type SQL = ReturnType<typeof sql.raw>;

export type Row = Record<string, any>;

/** A column name, quoted */
export const column = (name: string): SQL => sql`${sql.identifier(name)}`;

/** `"a", "b", "c"` */
export const columnList = (names: string[]): SQL =>
  sql.join(
    names.map((name) => sql.identifier(name)),
    sql`, `
  );

/** A value bound as a parameter, or inlined when it already is a SQL expression */
export const toValue = (value: unknown): SQL =>
  isSQLQuery(value) ? sql`${value}` : sql`${sql.param(value)}`;

/** `"col" in (...)`. Matches no row for an empty list, as knex's `whereIn` did. */
export const isIn = (name: string, values: readonly unknown[]): SQL =>
  values.length === 0
    ? sql`1 = 0`
    : sql`${column(name)} in (${sql.join(values.map(toValue), sql`, `)})`;

/** `"col" not in (...)`. Matches every row for an empty list, as knex's `whereNotIn` did. */
export const isNotIn = (name: string, values: readonly unknown[]): SQL =>
  values.length === 0
    ? sql`1 = 1`
    : sql`${column(name)} not in (${sql.join(values.map(toValue), sql`, `)})`;

/** `"a" = ? and "b" is null`. An empty object matches every row. */
export const equals = (conditions: Record<string, unknown>): SQL => {
  const parts = Object.entries(conditions).map(([name, value]) =>
    value === null ? sql`${column(name)} is null` : sql`${column(name)} = ${toValue(value)}`
  );

  return parts.length > 0 ? and(...parts) : sql`1 = 1`;
};

/** Joins conditions with `and` */
export const and = (...conditions: SQL[]): SQL => sql.join(conditions, sql` and `);

/** Joins conditions with `or`, each in parentheses */
export const or = (conditions: SQL[]): SQL =>
  sql.join(
    conditions.map((condition) => sql`(${condition})`),
    sql` or `
  );

/** Runs a select statement and returns its rows */
export const selectRows = async <TRow = Row>(executor: Executor, query: SQL): Promise<TRow[]> => {
  const { rows } = await executor.execute<TRow>(query);
  return rows;
};

/** `set "a" = ?, "b" = ?` assignments for an update */
export const assignments = (values: Row): SQL =>
  sql.join(
    Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => sql`${column(name)} = ${toValue(value)}`),
    sql`, `
  );

/**
 * `insert into "table" ("a", "b") values (?, ?), (?, ?)`.
 *
 * Rows may have different keys, as with knex: a column missing from a row gets its default value
 * (NULL on sqlite, which has no DEFAULT keyword in a VALUES list).
 */
export const insertStatement = (
  db: Database,
  tableName: string,
  rows: Row[],
  {
    ignoreDuplicates = false,
  }: {
    /**
     * Skip the rows that violate a unique constraint: `insert ignore` on mysql, `on conflict do
     * nothing` elsewhere, on any constraint or, given columns, on the constraint over them.
     */
    ignoreDuplicates?: boolean | string[];
  } = {}
): SQL => {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const missing = db.connection.client === 'sqlite' ? sql`NULL` : sql`DEFAULT`;

  const values = sql.join(
    rows.map(
      (row) =>
        sql`(${sql.join(
          columns.map((name) => (row[name] === undefined ? missing : toValue(row[name]))),
          sql`, `
        )})`
    ),
    sql`, `
  );

  if (!ignoreDuplicates) {
    return sql`insert into ${db.table(tableName)} (${columnList(columns)}) values ${values}`;
  }

  if (db.connection.client === 'mysql') {
    return sql`insert ignore into ${db.table(tableName)} (${columnList(columns)}) values ${values}`;
  }

  const target = Array.isArray(ignoreDuplicates) ? sql` (${columnList(ignoreDuplicates)})` : sql``;

  return sql`insert into ${db.table(tableName)} (${columnList(columns)}) values ${values} on conflict${target} do nothing`;
};

/**
 * Inserts rows in chunks of `batchSize` rows (the dialect's batch insert size by default), the
 * way knex's `batchInsert` did.
 */
export const batchInsert = async (
  db: Database,
  executor: Executor,
  tableName: string,
  rows: Row[],
  batchSize: number = db.dialect.getBatchInsertSize()
) => {
  for (let i = 0; i < rows.length; i += batchSize) {
    await executor.execute(insertStatement(db, tableName, rows.slice(i, i + batchSize)));
  }
};
