/**
 * DDL statements for Strapi's schema sync, rendered with Drizzle's `sql`.
 *
 * Column types reproduce what knex created for the same Strapi column definition, so databases
 * created before the move to Drizzle compare equal and are not altered.
 */
import { sql, type SQL } from 'drizzle-orm';

import type { Database } from '..';
import type { Executor } from '../connection';
import type { Column, ForeignKey, Index, Table } from './types';

type Client = 'postgres' | 'mysql' | 'sqlite';

const clientOf = (db: Database) => db.dialect.client as Client;

const id = (name: string) => sql.identifier(name);

const list = (names: string[]) => sql.join(names.map(id), sql`, `);

const optionsOf = (args: unknown[]): Record<string, any> =>
  (args.find((arg) => arg !== null && typeof arg === 'object' && !Array.isArray(arg)) as Record<
    string,
    any
  >) ?? {};

const num = (value: unknown, fallback: number) =>
  value === undefined || value === null || Number.isNaN(Number(value)) ? fallback : Number(value);

/** The SQL type of a column, as knex rendered it */
export const columnType = (client: Client, column: Column): string => {
  const { type, args = [] } = column;
  const options = optionsOf(args);

  switch (type) {
    case 'increments':
      return {
        postgres: 'serial primary key',
        mysql: 'int unsigned not null auto_increment primary key',
        sqlite: 'integer not null primary key autoincrement',
      }[client];
    case 'bigIncrements':
      return {
        postgres: 'bigserial primary key',
        mysql: 'bigint unsigned not null auto_increment primary key',
        sqlite: 'integer not null primary key autoincrement',
      }[client];
    case 'string':
      return `varchar(${num(args[0], 255)})`;
    case 'text': {
      if (client !== 'mysql') {
        return 'text';
      }
      switch (args[0]) {
        case 'medium':
        case 'mediumtext':
          return 'mediumtext';
        case 'long':
        case 'longtext':
          return 'longtext';
        default:
          return 'text';
      }
    }
    case 'json':
      return client === 'postgres' ? 'json' : 'json';
    case 'jsonb':
      return client === 'postgres' ? 'jsonb' : 'json';
    case 'integer':
      return client === 'mysql' ? 'int' : 'integer';
    case 'bigInteger':
      return 'bigint';
    case 'float':
      if (client === 'postgres') return 'real';
      if (client === 'sqlite') return 'float';
      return `float(${num(args[0], 8)}, ${num(args[1], 2)})`;
    case 'double':
      if (client === 'postgres') return 'double precision';
      if (client === 'sqlite') return 'float';
      return typeof args[0] === 'number'
        ? `double(${num(args[0], 8)}, ${num(args[1], 2)})`
        : 'double';
    case 'decimal':
      if (client === 'sqlite') return 'float';
      return `decimal(${num(args[0], 8)}, ${num(args[1], 2)})`;
    case 'boolean':
      return 'boolean';
    case 'date':
      return 'date';
    case 'time':
      return client === 'mysql' && typeof options.precision === 'number'
        ? `time(${options.precision})`
        : 'time';
    case 'datetime':
    case 'timestamp': {
      const precision = typeof options.precision === 'number' ? `(${options.precision})` : '';
      if (client === 'sqlite') return 'datetime';
      if (client === 'mysql') return `${type}${precision}`;
      const useTz = typeof options.useTz === 'boolean' ? options.useTz : true;
      return `${useTz ? 'timestamptz' : 'timestamp'}${precision}`;
    }
    case 'vector': {
      const dimensions = num(args[0], 0);
      if (client === 'postgres') {
        return dimensions > 0 ? `vector(${dimensions})` : 'vector';
      }
      // stored as a JSON array of numbers, in the column type of a JSON attribute
      return columnType(client, { name: column.name, type: 'jsonb' });
    }
    case 'specificType':
      return String(args[0]);
    default:
      throw new Error(`Unknown column type ${type}`);
  }
};

const escapeLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** A column default, formatted as knex did */
const formatDefault = (column: Column): SQL | undefined => {
  if (column.defaultTo === undefined || column.defaultTo === null) {
    return undefined;
  }

  const [value, options] = Array.isArray(column.defaultTo) ? column.defaultTo : [column.defaultTo];

  if (value === null) {
    return sql`default null`;
  }

  if ((options as { isRaw?: boolean } | undefined)?.isRaw) {
    return sql`default ${sql.raw(String(value))}`;
  }

  if (column.type === 'boolean') {
    const flag = value === 'false' || !value ? 0 : 1;
    return sql`default ${sql.raw(`'${flag}'`)}`;
  }

  if (typeof value === 'object') {
    return sql`default ${sql.raw(escapeLiteral(JSON.stringify(value)))}`;
  }

  return sql`default ${sql.raw(escapeLiteral(String(value)))}`;
};

const isIncrements = (column: Column) =>
  column.type === 'increments' || column.type === 'bigIncrements';

/** `"name" type [unsigned] [not] null [default x]` */
export const columnDefinition = (client: Client, column: Column): SQL => {
  const parts: SQL[] = [sql`${id(column.name)}`, sql.raw(columnType(client, column))];

  if (isIncrements(column)) {
    return sql.join(parts, sql` `);
  }

  if (client === 'mysql' && column.unsigned === true) {
    parts.push(sql.raw('unsigned'));
  }

  parts.push(sql.raw(column.notNullable === true ? 'not null' : 'null'));

  const defaultValue = formatDefault(column);
  if (defaultValue) {
    parts.push(defaultValue);
  }

  return sql.join(parts, sql` `);
};

const foreignKeyClause = (db: Database, foreignKey: ForeignKey): SQL => {
  const { name, columns, referencedColumns, referencedTable, onDelete, onUpdate } = foreignKey;
  const parts: SQL[] = [
    sql`constraint ${id(name)} foreign key (${list(columns)}) references ${db.table(
      referencedTable
    )} (${list(referencedColumns)})`,
  ];

  if (onDelete) {
    parts.push(sql.raw(`on delete ${onDelete}`));
  }

  if (onUpdate) {
    parts.push(sql.raw(`on update ${onUpdate}`));
  }

  return sql.join(parts, sql` `);
};

/** CREATE TABLE, then the statements creating its indexes */
export const createTable = (
  db: Database,
  table: Table,
  { inlineForeignKeys = clientOf(db) === 'sqlite', tableName = table.name } = {}
): SQL[] => {
  const client = clientOf(db);
  const definitions: SQL[] = (table.columns ?? []).map((column) =>
    columnDefinition(client, column)
  );

  // a primary key declared as an index (increments columns already are one)
  const hasIncrements = (table.columns ?? []).some(isIncrements);
  for (const index of table.indexes ?? []) {
    if (index.type === 'primary' && !hasIncrements) {
      definitions.push(
        client === 'postgres'
          ? sql`constraint ${id(index.name)} primary key (${list(index.columns)})`
          : sql`primary key (${list(index.columns)})`
      );
    }
  }

  if (inlineForeignKeys) {
    for (const foreignKey of table.foreignKeys ?? []) {
      definitions.push(foreignKeyClause(db, foreignKey));
    }
  }

  const statements = [sql`create table ${db.table(tableName)} (${sql.join(definitions, sql`, `)})`];

  for (const index of table.indexes ?? []) {
    if (index.type !== 'primary') {
      statements.push(...createIndex(db, tableName, index));
    }
  }

  return statements;
};

export const createIndex = (db: Database, tableName: string, index: Index): SQL[] => {
  const client = clientOf(db);
  const { name, columns, type } = index;
  const table = db.table(tableName);

  switch (type) {
    case 'primary':
      return client === 'mysql'
        ? [sql`alter table ${table} add primary key (${list(columns)})`]
        : [sql`alter table ${table} add constraint ${id(name)} primary key (${list(columns)})`];
    case 'unique':
      if (client === 'postgres') {
        return [sql`alter table ${table} add constraint ${id(name)} unique (${list(columns)})`];
      }
      if (client === 'mysql') {
        return [sql`alter table ${table} add unique ${id(name)}(${list(columns)})`];
      }
      return [sql`create unique index ${id(name)} on ${table} (${list(columns)})`];
    default: {
      if (index.vector) {
        return createVectorIndex(db, tableName, index);
      }

      if (client === 'mysql') {
        return [sql`alter table ${table} add index ${id(name)}(${list(columns)})`];
      }
      return [sql`create index ${id(name)} on ${table} (${list(columns)})`];
    }
  }
};

const VECTOR_OPCLASSES: Record<string, string> = {
  cosine: 'vector_cosine_ops',
  l2: 'vector_l2_ops',
  innerProduct: 'vector_ip_ops',
  l1: 'vector_l1_ops',
};

/** An approximate nearest neighbour index (pgvector HNSW). Other dialects scan. */
const createVectorIndex = (db: Database, tableName: string, index: Index): SQL[] => {
  if (clientOf(db) !== 'postgres') {
    return [];
  }

  const { metric = 'cosine', method = 'hnsw' } = index.vector ?? {};
  const opclass = VECTOR_OPCLASSES[metric] ?? VECTOR_OPCLASSES.cosine;

  return [
    sql`create index ${id(index.name)} on ${db.table(tableName)} using ${sql.raw(
      method === 'ivfflat' ? 'ivfflat' : 'hnsw'
    )} (${sql.join(
      index.columns.map((column) => sql`${id(column)} ${sql.raw(opclass)}`),
      sql`, `
    )})`,
  ];
};

export const dropIndex = (db: Database, tableName: string, index: Index): SQL[] => {
  const client = clientOf(db);
  const { name, type } = index;
  const table = db.table(tableName);
  const schema = db.getSchemaName();

  switch (type) {
    case 'primary':
      return client === 'mysql'
        ? [sql`alter table ${table} drop primary key`]
        : [sql`alter table ${table} drop constraint ${id(name)}`];
    case 'unique':
      if (client === 'postgres') {
        return [sql`alter table ${table} drop constraint ${id(name)}`];
      }
      if (client === 'mysql') {
        return [sql`alter table ${table} drop index ${id(name)}`];
      }
      return [sql`drop index ${id(name)}`];
    default:
      if (client === 'mysql') {
        return [sql`alter table ${table} drop index ${id(name)}`];
      }
      if (client === 'postgres' && schema) {
        return [sql`drop index ${id(schema)}.${id(name)}`];
      }
      return [sql`drop index ${id(name)}`];
  }
};

export const addForeignKey = (db: Database, tableName: string, foreignKey: ForeignKey): SQL =>
  sql`alter table ${db.table(tableName)} add ${foreignKeyClause(db, foreignKey)}`;

export const dropForeignKey = (db: Database, tableName: string, name: string): SQL =>
  clientOf(db) === 'mysql'
    ? sql`alter table ${db.table(tableName)} drop foreign key ${id(name)}`
    : sql`alter table ${db.table(tableName)} drop constraint ${id(name)}`;

export const addColumn = (db: Database, tableName: string, column: Column): SQL =>
  sql`alter table ${db.table(tableName)} add ${clientOf(db) === 'postgres' ? sql`column ` : sql``}${columnDefinition(
    clientOf(db),
    column
  )}`;

export const dropColumn = (db: Database, tableName: string, columnName: string): SQL =>
  sql`alter table ${db.table(tableName)} drop column ${id(columnName)}`;

/** Changes the type, nullability and default of a column (postgres, mysql) */
export const alterColumn = (db: Database, tableName: string, column: Column): SQL[] => {
  const client = clientOf(db);
  const table = db.table(tableName);

  if (client === 'mysql') {
    return [sql`alter table ${table} modify ${columnDefinition(client, column)}`];
  }

  if (client === 'sqlite') {
    throw new Error('SQLite columns are altered by rebuilding their table');
  }

  const type = sql.raw(
    columnType(client, isIncrements(column) ? { ...column, type: 'integer' } : column)
  );
  const statements = [
    sql`alter table ${table} alter column ${id(column.name)} drop default`,
    sql`alter table ${table} alter column ${id(column.name)} drop not null`,
    sql`alter table ${table} alter column ${id(column.name)} type ${type} using (${id(
      column.name
    )}::${type})`,
  ];

  const defaultValue = formatDefault(column);
  if (defaultValue) {
    statements.push(sql`alter table ${table} alter column ${id(column.name)} set ${defaultValue}`);
  }

  if (column.notNullable === true) {
    statements.push(sql`alter table ${table} alter column ${id(column.name)} set not null`);
  }

  return statements;
};

export const dropTable = (db: Database, tableName: string): SQL =>
  sql`drop table if exists ${db.table(tableName)}`;

export const renameTable = (db: Database, from: string, to: string): SQL =>
  clientOf(db) === 'mysql'
    ? sql`rename table ${db.table(from)} to ${db.table(to)}`
    : sql`alter table ${db.table(from)} rename to ${id(to)}`;

export const renameColumn = (db: Database, tableName: string, from: string, to: string): SQL =>
  sql`alter table ${db.table(tableName)} rename column ${id(from)} to ${id(to)}`;

let rebuildCounter = 0;

/**
 * SQLite cannot alter a column or a foreign key: create the table as it should be, copy the rows
 * of the columns both versions share, then swap the tables. Foreign key checks must be off
 * (`dialect.startSchemaUpdate()`).
 */
export const rebuildSqliteTable = async (
  db: Database,
  trx: Executor,
  table: Table
): Promise<void> => {
  rebuildCounter += 1;
  const tempName = `_strapi_temp_${table.name}_${rebuildCounter}`.slice(0, 60);

  const { rows: currentColumns } = await trx.execute<{ name: string }>(
    sql`pragma table_info(${id(table.name)})`
  );
  const existing = new Set(currentColumns.map((column) => column.name));
  const shared = table.columns.map((column) => column.name).filter((name) => existing.has(name));

  // indexes are created on the final name, after the swap
  const [create] = createTable(
    db,
    { ...table, indexes: table.indexes.filter((index) => index.type === 'primary') },
    { inlineForeignKeys: true, tableName: tempName }
  );
  await trx.execute(create);

  if (shared.length > 0) {
    await trx.execute(
      sql`insert into ${id(tempName)} (${list(shared)}) select ${list(shared)} from ${id(table.name)}`
    );
  }

  await trx.execute(sql`drop table ${id(table.name)}`);
  await trx.execute(sql`alter table ${id(tempName)} rename to ${id(table.name)}`);

  for (const index of table.indexes) {
    if (index.type !== 'primary') {
      for (const statement of createIndex(db, table.name, index)) {
        await trx.execute(statement);
      }
    }
  }
};

/** Whether a table exists (in the configured schema, on postgres) */
export const hasTable = async (db: Database, tableName: string, trx?: Executor) => {
  const executor = trx ?? db.getExecutor();

  switch (clientOf(db)) {
    case 'postgres': {
      const { rows } = await executor.execute(
        sql`select 1 from information_schema.tables where table_schema = ${
          db.getSchemaName() ?? sql`current_schema()`
        } and table_name = ${tableName}`
      );
      return rows.length > 0;
    }
    case 'mysql': {
      const { rows } = await executor.execute(
        sql`select 1 from information_schema.tables where table_schema = database() and table_name = ${tableName}`
      );
      return rows.length > 0;
    }
    default: {
      const { rows } = await executor.execute(
        sql`select 1 from sqlite_master where type = 'table' and name = ${tableName}`
      );
      return rows.length > 0;
    }
  }
};

/** Whether a column exists on a table */
export const hasColumn = async (
  db: Database,
  tableName: string,
  columnName: string,
  trx?: Executor
) => {
  const executor = trx ?? db.getExecutor();

  switch (clientOf(db)) {
    case 'postgres': {
      const { rows } = await executor.execute(
        sql`select 1 from information_schema.columns where table_schema = ${
          db.getSchemaName() ?? sql`current_schema()`
        } and table_name = ${tableName} and column_name = ${columnName}`
      );
      return rows.length > 0;
    }
    case 'mysql': {
      const { rows } = await executor.execute(
        sql`select 1 from information_schema.columns where table_schema = database() and table_name = ${tableName} and column_name = ${columnName}`
      );
      return rows.length > 0;
    }
    default: {
      const { rows } = await executor.execute<{ name: string }>(
        sql`pragma table_info(${id(tableName)})`
      );
      return rows.some((row) => row.name === columnName);
    }
  }
};

/** Runs statements one after the other */
export const runAll = async (executor: Executor, statements: SQL[]) => {
  for (const statement of statements) {
    await executor.execute(statement);
  }
};
