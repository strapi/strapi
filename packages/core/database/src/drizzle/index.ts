import * as pg from 'drizzle-orm/pg-core';
import * as mysql from 'drizzle-orm/mysql-core';
import * as sqlite from 'drizzle-orm/sqlite-core';

import type { Database } from '..';
import { metadataToSchema } from '../schema/schema';
import type { Column, Table } from '../schema/types';

/**
 * The Drizzle schema of a Strapi database, generated from the models (content types,
 * components and join tables). Columns are keyed by attribute name on model tables, and by
 * column name otherwise.
 *
 * Strapi's own queries do not need it: they are compiled from the query builder state. It is
 * there to write typed, hand-written queries with Drizzle:
 *
 * @example
 * const { articles } = strapi.db.tables;
 * const rows = await strapi.db.drizzle
 *   .select({ id: articles.id, title: articles.title })
 *   .from(articles)
 *   .where(eq(articles.locale, 'en'));
 */
export interface DrizzleSchema {
  /** Tables by table name */
  tables: Record<string, any>;
  /** Tables by model uid */
  models: Record<string, any>;
}

type ColumnFactory = (column: Column) => any;

const numberArg = (value: unknown, fallback?: number) =>
  typeof value === 'number' ? value : fallback;

const optionsArg = (column: Column): Record<string, any> => {
  const arg = (column.args ?? []).find((value) => value && typeof value === 'object');
  return (arg as Record<string, any>) ?? {};
};

const postgresColumn: ColumnFactory = (column) => {
  const { name, args = [] } = column;
  switch (column.type) {
    case 'increments':
      return pg.serial(name).primaryKey();
    case 'bigIncrements':
      return pg.bigserial(name, { mode: 'number' }).primaryKey();
    case 'string':
      return pg.varchar(name, { length: numberArg(args[0], 255) });
    case 'text':
      return pg.text(name);
    case 'json':
    case 'jsonb':
      return pg.jsonb(name);
    case 'integer':
      return pg.integer(name);
    case 'bigInteger':
      return pg.bigint(name, { mode: 'string' as any });
    case 'float':
      return pg.real(name);
    case 'double':
      return pg.doublePrecision(name);
    case 'decimal':
      return pg.numeric(name, { precision: numberArg(args[0], 8)!, scale: numberArg(args[1], 2)! });
    case 'date':
      return pg.date(name, { mode: 'string' });
    case 'time':
      return pg.time(name, { precision: optionsArg(column).precision });
    case 'datetime':
    case 'timestamp':
      return pg.timestamp(name, {
        mode: 'string',
        precision: optionsArg(column).precision,
        withTimezone: optionsArg(column).useTz ?? false,
      });
    case 'boolean':
      return pg.boolean(name);
    case 'vector':
      return pg.vector(name, { dimensions: numberArg(args[0], 0)! });
    default:
      return pg.text(name);
  }
};

const mysqlColumn: ColumnFactory = (column) => {
  const { name, args = [] } = column;
  const unsigned = column.unsigned === true;
  switch (column.type) {
    case 'increments':
      return mysql.int(name, { unsigned: true }).autoincrement().primaryKey();
    case 'bigIncrements':
      return mysql.bigint(name, { mode: 'number', unsigned: true }).autoincrement().primaryKey();
    case 'string':
      return mysql.varchar(name, { length: numberArg(args[0], 255)! });
    case 'text':
      return args[0] === 'longtext' ? mysql.longtext(name) : mysql.text(name);
    case 'json':
    case 'jsonb':
    case 'vector':
      return mysql.json(name);
    case 'integer':
      return mysql.int(name, { unsigned });
    case 'bigInteger':
      return mysql.bigint(name, { mode: 'string' as any, unsigned });
    case 'float':
      return mysql.float(name);
    case 'double':
      return mysql.double(name);
    case 'decimal':
      return mysql.decimal(name, {
        precision: numberArg(args[0], 8),
        scale: numberArg(args[1], 2),
      });
    case 'date':
      return mysql.date(name, { mode: 'string' });
    case 'time':
      return mysql.time(name, { fsp: optionsArg(column).precision });
    case 'datetime':
      return mysql.datetime(name, { mode: 'string', fsp: optionsArg(column).precision });
    case 'timestamp':
      return mysql.timestamp(name, { mode: 'string', fsp: optionsArg(column).precision });
    case 'boolean':
      return mysql.boolean(name);
    default:
      return mysql.text(name);
  }
};

const sqliteColumn: ColumnFactory = (column) => {
  const { name } = column;
  switch (column.type) {
    case 'increments':
    case 'bigIncrements':
      return sqlite.integer(name).primaryKey({ autoIncrement: true });
    case 'string':
    case 'text':
    case 'date':
    case 'time':
      return sqlite.text(name);
    case 'json':
    case 'jsonb':
    case 'vector':
      return sqlite.text(name, { mode: 'json' });
    case 'integer':
    case 'bigInteger':
      return sqlite.integer(name);
    case 'float':
    case 'double':
    case 'decimal':
      return sqlite.real(name);
    case 'datetime':
    case 'timestamp':
      // knex bound JS dates as epoch milliseconds, and Strapi kept doing so
      return sqlite.integer(name, { mode: 'timestamp_ms' });
    case 'boolean':
      return sqlite.integer(name, { mode: 'boolean' });
    default:
      return sqlite.text(name);
  }
};

const factories = {
  postgres: { column: postgresColumn, table: pg.pgTable },
  mysql: { column: mysqlColumn, table: mysql.mysqlTable },
  sqlite: { column: sqliteColumn, table: sqlite.sqliteTable },
} as const;

const buildColumn = (factory: ColumnFactory, column: Column) => {
  let builder = factory(column);

  if (column.notNullable === true && column.type !== 'increments') {
    builder = builder.notNull();
  }

  if (column.defaultTo !== null && column.defaultTo !== undefined) {
    const [value, options] = Array.isArray(column.defaultTo)
      ? column.defaultTo
      : [column.defaultTo];
    if (!(options as { isRaw?: boolean } | undefined)?.isRaw) {
      builder = builder.default(value);
    }
  }

  return builder;
};

/**
 * Builds the Drizzle table of a Strapi table definition, for the database's dialect.
 *
 * @param keys column name → property name on the Drizzle table
 */
export const toDrizzleTable = (
  client: keyof typeof factories,
  table: Table,
  keys: Record<string, string> = {},
  schemaName?: string
) => {
  const { column: columnFactory, table: tableFactory } = factories[client];

  const columns: Record<string, any> = {};
  for (const column of table.columns) {
    columns[keys[column.name] ?? column.name] = buildColumn(columnFactory, column);
  }

  if (client === 'postgres' && schemaName) {
    return pg.pgSchema(schemaName).table(table.name, columns);
  }

  return (tableFactory as any)(table.name, columns);
};

export const createDrizzleSchema = (db: Database): DrizzleSchema => {
  const client = db.dialect.client as keyof typeof factories;
  const schema = metadataToSchema(db.metadata, { client });
  const schemaName = db.getSchemaName();

  const metaByTable = new Map<string, { uid: string; columnToAttribute: Record<string, string> }>();
  db.metadata.forEach((meta) => {
    metaByTable.set(meta.tableName, { uid: meta.uid, columnToAttribute: meta.columnToAttribute });
  });

  const tables: Record<string, any> = {};
  const models: Record<string, any> = {};

  for (const table of schema.tables) {
    const meta = metaByTable.get(table.name);
    const drizzleTable = toDrizzleTable(client, table, meta?.columnToAttribute, schemaName);
    tables[table.name] = drizzleTable;
    if (meta) {
      models[meta.uid] = drizzleTable;
    }
  }

  return { tables, models };
};
