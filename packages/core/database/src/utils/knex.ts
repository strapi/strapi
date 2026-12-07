import type { Knex } from 'knex';

import KnexBuilder from 'knex/lib/query/querybuilder';
import KnexRaw from 'knex/lib/raw';

import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { PgDialect } from 'drizzle-orm/pg-core';
import { SQLiteDialect } from 'drizzle-orm/sqlite-core';
import type { SQLWrapper } from 'drizzle-orm';

import type { Database } from '..';

/** A Drizzle query or SQL (`db.drizzle().select()...`, ``drizzleOrm.sql`...` ``) */
export const isDrizzleSql = (value: unknown): value is SQLWrapper =>
  value !== null && typeof value === 'object' && typeof (value as any).getSQL === 'function';

const drizzleDialects: Record<string, { sqlToQuery(sql: unknown): DrizzleQuery }> = {};

interface DrizzleQuery {
  sql: string;
  params: unknown[];
}

/** The Drizzle dialect that compiles SQL for a Knex client */
const drizzleDialectOf = (knexClient: string): { sqlToQuery(sql: unknown): DrizzleQuery } => {
  if (!drizzleDialects[knexClient]) {
    if (knexClient === 'pg' || knexClient === 'postgres' || knexClient === 'postgresql') {
      drizzleDialects[knexClient] = new PgDialect() as never;
    } else if (knexClient === 'mysql' || knexClient === 'mysql2') {
      drizzleDialects[knexClient] = new MySqlDialect() as never;
    } else {
      drizzleDialects[knexClient] = new SQLiteDialect() as never;
    }
  }
  return drizzleDialects[knexClient];
};

/**
 * A Drizzle query or SQL as a Knex raw, for the Knex engine: code written with `db.drizzle()`
 * passes subqueries (`{ id: { $in: subquery } }`) to Strapi's query builder on both engines.
 *
 * @internal
 */
export const drizzleToKnexRaw = (knex: Knex | Knex.Client, value: SQLWrapper): Knex.Raw => {
  const client = ((knex as Knex).client ?? knex) as Knex.Client & { config: { client: unknown } };
  const compiled =
    typeof (value as any).toSQL === 'function'
      ? ((value as any).toSQL() as DrizzleQuery)
      : drizzleDialectOf(String(client.config.client)).sqlToQuery(value.getSQL());

  // Postgres numbers its parameters (`$1`): Knex reads `?`, so escape literal ones first. The
  // other dialects already use `?`.
  const text = /\$\d/.test(compiled.sql)
    ? compiled.sql.replace(/\?/g, '\\?').replace(/\$\d+/g, '?')
    : compiled.sql;
  return client.raw(text, compiled.params as Knex.RawBinding[]) as Knex.Raw;
};

/**
 * @internal
 */
export function isKnexQuery(value: unknown): value is Knex.Raw | Knex.QueryBuilder {
  return value instanceof KnexBuilder || value instanceof KnexRaw;
}

/**
 * Applies the configured `settings.queryTimeout` (milliseconds) to a query so that the database
 * cancels it once the timeout elapses, instead of letting it run to completion while it holds a
 * pooled connection.
 *
 * A no-op when the setting is unset, or when the dialect cannot cancel queries (only the pg and
 * mysql knex clients can; knex throws when `{ cancel: true }` is used on any other client, and the
 * synchronous better-sqlite3 driver would never fire the timer anyway).
 *
 * @internal
 */
export function applyQueryTimeout<T extends Knex.Raw | Knex.QueryBuilder>(
  query: T,
  db: Database
): T {
  const { queryTimeout } = db.config.settings;

  if (queryTimeout === undefined || !canCancelQuery(db)) {
    return query;
  }

  return query.timeout(queryTimeout, { cancel: true }) as T;
}

const canCancelQuery = (db: Database) =>
  (db.connection.client as { canCancelQuery?: boolean }).canCancelQuery === true;

/**
 * Adds the name of the schema to the table name if the schema was defined by the user.
 * Users can set the db schema only for Postgres in strapi database config.
 */
export const addSchema = (db: Database, tableName: string): string => {
  const schemaName = db.getSchemaName();
  return schemaName ? `${schemaName}.${tableName}` : tableName;
};
