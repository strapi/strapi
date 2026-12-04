import { is, SQL, sql } from 'drizzle-orm';
import type { SQLWrapper } from 'drizzle-orm';

import type { Database } from '..';

/**
 * Whether a value is a SQL expression (a Drizzle `sql` object or anything with `getSQL()`, such
 * as a query builder subquery or a Drizzle column), rather than a value to bind.
 */
export function isSQLQuery(value: unknown): value is SQLWrapper {
  return (
    is(value, SQL) ||
    (value !== null &&
      typeof value === 'object' &&
      typeof (value as Partial<SQLWrapper>).getSQL === 'function')
  );
}

/** `a.b.c` → `"a"."b"."c"`. A `*` part is left unquoted. */
export const ref = (path: string): SQL => {
  const parts = path.split('.');
  return sql.join(
    parts.map((part) => (part === '*' ? sql.raw('*') : sql.identifier(part))),
    sql.raw('.')
  );
};

/** `name` or `name as alias` → table reference. */
export const tableRef = (db: Database, name: string, alias?: string): SQL => {
  const table = db.table(name);
  return alias ? sql`${table} as ${sql.identifier(alias)}` : table;
};

/** Converts a value or expression to SQL: expressions as is, values as bound parameters. */
export const toSQL = (value: unknown): SQL => {
  if (is(value, SQL)) {
    return value;
  }

  if (isSQLQuery(value)) {
    return value.getSQL();
  }

  return sql`${sql.param(value)}`;
};

/** Wraps a subquery in parentheses. */
export const subquery = (value: SQLWrapper): SQL => sql`(${value.getSQL()})`;

/**
 * Adds the name of the schema to the table name if the schema was defined by the user.
 * Users can set the db schema only for Postgres in strapi database config.
 */
export const addSchema = (db: Database, tableName: string): string => {
  const schemaName = db.getSchemaName();
  return schemaName ? `${schemaName}.${tableName}` : tableName;
};

export { sql };

/**
 * Builds a Drizzle `sql` object from a SQL string with knex-style placeholders: `??` for
 * identifiers (`a.b` is qualified) and `?` for values. An array binds a comma-separated list; a
 * SQL object is inlined. `\?` is a literal question mark.
 *
 * Prefer the `sql` template tag in new code; this keeps hand-written statements readable.
 *
 * @example
 * raw('select ?? from ?? where ?? = ?', ['id', 'files', 'name', 'logo.png'])
 */
export const raw = (text: string, bindings: unknown[] | unknown = []): SQL => {
  const values = Array.isArray(bindings) ? [...bindings] : [bindings];
  const chunks: SQL[] = [];
  let buffer = '';
  let index = 0;

  const flush = () => {
    if (buffer) {
      chunks.push(sql.raw(buffer));
      buffer = '';
    }
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (char === '\\' && text[i + 1] === '?') {
      buffer += '?';
      i += 1;
      continue;
    }

    if (char !== '?') {
      buffer += char;
      continue;
    }

    flush();
    if (index >= values.length) {
      throw new Error(`Missing binding ${index} for raw query: ${text}`);
    }
    const value = values[index];
    index += 1;

    if (text[i + 1] === '?') {
      i += 1;
      const names = Array.isArray(value) ? value : [value];
      chunks.push(
        sql.join(
          names.map((name) => (isSQLQuery(name) ? toSQL(name) : ref(String(name)))),
          sql.raw(', ')
        )
      );
      continue;
    }

    if (Array.isArray(value)) {
      chunks.push(sql.join(value.map(toSQL), sql.raw(', ')));
    } else {
      chunks.push(toSQL(value));
    }
  }

  flush();

  return sql.join(chunks);
};

/** `{ a: 1, b: null }` → `"a" = 1 and "b" is null`. An empty object matches every row. */
export const equals = (where: Record<string, unknown>): SQL => {
  const conditions = Object.entries(where).map(([column, value]) =>
    value === null ? sql`${ref(column)} is null` : sql`${ref(column)} = ${toSQL(value)}`
  );

  return conditions.length > 0 ? sql.join(conditions, sql` and `) : sql`1 = 1`;
};

/** `{ a: 1 }` → `"a" = 1`, for UPDATE ... SET */
export const assignments = (values: Record<string, unknown>): SQL =>
  sql.join(
    Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([column, value]) => sql`${sql.identifier(column)} = ${toSQL(value)}`),
    sql`, `
  );
