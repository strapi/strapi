import _ from 'lodash';
/**
 * Statement assembly for the query builder. Every piece is a Drizzle `SQL` object: the
 * dialect renders identifiers, placeholders and bindings when the statement runs.
 */
import { sql, type SQL } from 'drizzle-orm';

import { isSQLQuery, ref, toSQL } from '../utils/sql';

export type ClientName = 'postgres' | 'mysql' | 'sqlite' | string;

export type Direction = 'asc' | 'desc';

export interface OrderTerm {
  expression: SQL;
  order?: Direction;
  nulls?: 'first' | 'last';
}

export interface SelectParts {
  distinct: boolean;
  columns: SQL[];
  from: SQL;
  joins: SQL[];
  where: SQL[];
  groupBy: SQL[];
  orderBy: OrderTerm[];
  limit: number | null;
  offset: number | null;
  forUpdate: boolean;
}

export const emptySelect = (from: SQL): SelectParts => ({
  distinct: false,
  columns: [],
  from,
  joins: [],
  where: [],
  groupBy: [],
  orderBy: [],
  limit: null,
  offset: null,
  forUpdate: false,
});

const AS_PATTERN = /^(.+?)\s+as\s+(.+)$/i;

/**
 * A column reference written as a string: `col`, `t0.col`, `t0.*`, or any of these followed by
 * ` as alias`.
 */
export const columnRef = (column: string): SQL => {
  const match = AS_PATTERN.exec(column.trim());
  if (match) {
    return sql`${ref(match[1].trim())} as ${sql.identifier(match[2].trim())}`;
  }

  return ref(column.trim());
};

/** A column (string), or an expression, as SQL */
export const toExpression = (value: unknown): SQL =>
  typeof value === 'string' ? columnRef(value) : toSQL(value);

/** An operand: an expression is inlined, anything else bound */
export const toOperand = (value: unknown): SQL => {
  if (isSQLQuery(value)) {
    return toSQL(value);
  }

  return sql`${sql.param(value)}`;
};

export const and = (conditions: Array<SQL | undefined>): SQL | undefined => {
  const list = conditions.filter((condition): condition is SQL => condition !== undefined);
  if (list.length === 0) {
    return undefined;
  }
  if (list.length === 1) {
    return list[0];
  }
  return sql`(${sql.join(list, sql` and `)})`;
};

export const or = (conditions: Array<SQL | undefined>): SQL | undefined => {
  const list = conditions.filter((condition): condition is SQL => condition !== undefined);
  if (list.length === 0) {
    return undefined;
  }
  if (list.length === 1) {
    return list[0];
  }
  return sql`(${sql.join(list, sql` or `)})`;
};

export const not = (condition: SQL | undefined): SQL | undefined =>
  condition === undefined ? undefined : sql`not ${condition}`;

const toDirection = (order?: string): Direction => {
  const normalized = (order ?? 'asc').toString().toLowerCase();
  if (normalized !== 'asc' && normalized !== 'desc') {
    throw new Error(`Invalid order direction ${order}`);
  }
  return normalized;
};

export const renderOrderBy = (terms: OrderTerm[], client: ClientName): SQL | undefined => {
  if (terms.length === 0) {
    return undefined;
  }

  const rendered = terms.flatMap(({ expression, order, nulls }) => {
    const direction = sql.raw(toDirection(order));

    if (!nulls) {
      return [sql`${expression} ${direction}`];
    }

    // MySQL has no NULLS FIRST/LAST: order by the null test first
    if (client === 'mysql') {
      const nullTest =
        nulls === 'last' ? sql`(${expression} is null)` : sql`(${expression} is not null)`;
      return [nullTest, sql`${expression} ${direction}`];
    }

    return [sql`${expression} ${direction} nulls ${sql.raw(nulls)}`];
  });

  return sql`order by ${sql.join(rendered, sql`, `)}`;
};

const toCount = (value: number | null, name: string): number | null => {
  if (value === null || value === undefined) {
    return null;
  }

  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number)) {
    throw new Error(`Invalid ${name} ${value}: expected an integer`);
  }

  return number < 0 ? null : number;
};

export const renderLimitOffset = (
  limitValue: number | null,
  offsetValue: number | null,
  client: ClientName
): SQL | undefined => {
  const limit = toCount(limitValue, 'limit');
  const offset = toCount(offsetValue, 'offset') || null;

  if (limit === null && offset === null) {
    return undefined;
  }

  const parts: SQL[] = [];

  if (limit !== null) {
    parts.push(sql`limit ${sql.raw(String(limit))}`);
  } else if (client === 'mysql') {
    // MySQL requires a limit with an offset: the largest one it accepts
    parts.push(sql.raw('limit 18446744073709551615'));
  } else if (client === 'sqlite') {
    parts.push(sql.raw('limit -1'));
  }

  if (offset !== null) {
    parts.push(sql`offset ${sql.raw(String(offset))}`);
  }

  return sql.join(parts, sql` `);
};

export const renderSelect = (parts: SelectParts, client: ClientName): SQL => {
  const columns = parts.columns.length > 0 ? sql.join(parts.columns, sql`, `) : sql.raw('*');

  const chunks: SQL[] = [
    parts.distinct ? sql`select distinct ${columns}` : sql`select ${columns}`,
    sql`from ${parts.from}`,
  ];

  chunks.push(...parts.joins);

  const where = and(parts.where);
  if (where) {
    chunks.push(sql`where ${where}`);
  }

  if (parts.groupBy.length > 0) {
    chunks.push(sql`group by ${sql.join(parts.groupBy, sql`, `)}`);
  }

  const orderBy = renderOrderBy(parts.orderBy, client);
  if (orderBy) {
    chunks.push(orderBy);
  }

  const limitOffset = renderLimitOffset(parts.limit, parts.offset, client);
  if (limitOffset) {
    chunks.push(limitOffset);
  }

  if (parts.forUpdate && client !== 'sqlite') {
    chunks.push(sql.raw('for update'));
  }

  return sql.join(chunks, sql` `);
};

export interface InsertOptions {
  table: SQL;
  rows: Array<Record<string, unknown>>;
  client: ClientName;
  returning?: string[];
  onConflict?: string[] | string | null;
  merge?: string[] | Record<string, unknown> | boolean | null;
  ignore?: boolean;
}

export const renderInsert = ({
  table,
  rows,
  client,
  returning,
  onConflict,
  merge,
  ignore,
}: InsertOptions): SQL => {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];

  const insertKeyword =
    client === 'mysql' && ignore && !merge ? 'insert ignore into' : 'insert into';

  let statement: SQL;
  if (columns.length === 0) {
    statement =
      client === 'mysql'
        ? sql`${sql.raw(insertKeyword)} ${table} () values ${sql.join(
            rows.map(() => sql`()`),
            sql`, `
          )}`
        : sql`${sql.raw(insertKeyword)} ${table} default values`;
  } else {
    // a column missing from a row gets its default, or null on SQLite, which has no DEFAULT
    // keyword in a values list
    const missing = client === 'sqlite' ? sql`null` : sql`default`;
    const values = rows.map(
      (row) =>
        sql`(${sql.join(
          columns.map((column) =>
            column in row && row[column] !== undefined ? toOperand(row[column]) : missing
          ),
          sql`, `
        )})`
    );

    statement = sql`${sql.raw(insertKeyword)} ${table} (${sql.join(
      columns.map((column) => sql.identifier(column)),
      sql`, `
    )}) values ${sql.join(values, sql`, `)}`;
  }

  const conflictColumns = onConflict ? _.castArray(onConflict) : [];

  if (merge) {
    const assignments = mergeAssignments(merge, columns, conflictColumns, client);

    if (client === 'mysql') {
      statement = sql`${statement} on duplicate key update ${assignments}`;
    } else {
      statement = sql`${statement} on conflict (${sql.join(
        conflictColumns.map((column) => sql.identifier(column)),
        sql`, `
      )}) do update set ${assignments}`;
    }
  } else if (ignore && client !== 'mysql') {
    const target =
      conflictColumns.length > 0
        ? sql` (${sql.join(
            conflictColumns.map((column) => sql.identifier(column)),
            sql`, `
          )})`
        : sql``;
    statement = sql`${statement} on conflict${target} do nothing`;
  }

  if (returning && returning.length > 0 && client !== 'mysql') {
    statement = sql`${statement} returning ${sql.join(
      returning.map((column) => sql.identifier(column)),
      sql`, `
    )}`;
  }

  return statement;
};

const mergeAssignments = (
  merge: NonNullable<InsertOptions['merge']>,
  columns: string[],
  conflictColumns: string[],
  client: ClientName
): SQL => {
  const fromInserted = (column: string) =>
    client === 'mysql'
      ? sql`${sql.identifier(column)} = values(${sql.identifier(column)})`
      : sql`${sql.identifier(column)} = excluded.${sql.identifier(column)}`;

  if (merge === true) {
    const updated = columns.filter((column) => !conflictColumns.includes(column));
    return sql.join((updated.length > 0 ? updated : columns).map(fromInserted), sql`, `);
  }

  if (Array.isArray(merge)) {
    return sql.join(merge.map(fromInserted), sql`, `);
  }

  return sql.join(
    Object.entries(merge).map(
      ([column, value]) => sql`${sql.identifier(column)} = ${toOperand(value)}`
    ),
    sql`, `
  );
};

export interface UpdateOptions {
  table: SQL;
  data: Record<string, unknown> | null;
  increments: Array<{ column: string; amount: number }>;
  decrements: Array<{ column: string; amount: number }>;
  where?: SQL;
}

export const renderUpdate = ({
  table,
  data,
  increments,
  decrements,
  where,
}: UpdateOptions): SQL => {
  const assignments: SQL[] = [];

  for (const [column, value] of Object.entries(data ?? {})) {
    if (value === undefined) {
      continue;
    }
    assignments.push(sql`${sql.identifier(column)} = ${toOperand(value)}`);
  }

  for (const { column, amount } of increments) {
    assignments.push(
      sql`${sql.identifier(column)} = ${sql.identifier(column)} + ${sql.param(amount)}`
    );
  }

  for (const { column, amount } of decrements) {
    assignments.push(
      sql`${sql.identifier(column)} = ${sql.identifier(column)} - ${sql.param(amount)}`
    );
  }

  if (assignments.length === 0) {
    throw new Error(
      'Empty .update() call detected! Update data does not contain any values to update.'
    );
  }

  const statement = sql`update ${table} set ${sql.join(assignments, sql`, `)}`;
  return where ? sql`${statement} where ${where}` : statement;
};

export const renderDelete = (table: SQL, where?: SQL): SQL => {
  const statement = sql`delete from ${table}`;
  return where ? sql`${statement} where ${where}` : statement;
};

export const renderTruncate = (table: SQL, tableName: string, client: ClientName): SQL[] => {
  switch (client) {
    case 'postgres':
      return [sql`truncate ${table} restart identity`];
    case 'sqlite':
      return [
        sql`delete from ${table}`,
        sql`delete from sqlite_sequence where name = ${tableName}`,
      ];
    default:
      return [sql`truncate ${table}`];
  }
};
