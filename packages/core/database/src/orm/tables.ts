/**
 * Builds Drizzle table objects from Strapi's dialect-neutral `Schema`.
 *
 * The Drizzle tables must describe exactly the DDL that Strapi has always produced (it was
 * produced by Knex until now), so that drizzle-kit sees no difference on an existing database.
 * Column types are therefore declared with the exact SQL type names Knex used, through
 * `customType`, instead of Drizzle's typed builders, whose SQL types differ in places
 * (`real` vs `float`, `text` vs `varchar(255)`, ...).
 *
 * Values are passed to and from the driver untouched: Strapi's field layer (`src/fields`) owns
 * value conversion, as it did with Knex.
 *
 * Object keys of the returned tables and of their columns are the database names, so Strapi
 * metadata (which already knows column names) can address them without another mapping.
 */
import { sql, type SQL } from 'drizzle-orm';
import * as sqliteCore from 'drizzle-orm/sqlite-core';
import * as pgCore from 'drizzle-orm/pg-core';
import * as mysqlCore from 'drizzle-orm/mysql-core';

import type { Column, ForeignKey, Index, Schema, Table } from '../schema/types';

export type OrmDialect = 'sqlite' | 'postgres' | 'mysql';

export type DrizzleTable = sqliteCore.SQLiteTable | pgCore.PgTable | mysqlCore.MySqlTable;
export type DrizzleTables = Record<string, DrizzleTable>;

export interface BuildTablesOptions {
  dialect: OrmDialect;
  /** Postgres schema name (`connection.schema`), when not `public` */
  schemaName?: string;
}

/**
 * The SQL type that Knex emitted for a Strapi column type, per dialect.
 * `null` means the column is an auto-increment primary key, which is declared separately.
 */
const sqlType = (column: Column, dialect: OrmDialect): string | null => {
  const { type, args = [] } = column;
  const opts = (args[0] ?? {}) as { precision?: number; useTz?: boolean };

  switch (type) {
    case 'increments':
      return null;
    case 'string': {
      const length = typeof args[0] === 'number' ? args[0] : 255;
      return `varchar(${length})`;
    }
    case 'text': {
      if (dialect === 'mysql') {
        const size = args[0];
        return size === 'longtext' || size === 'mediumtext' ? size : 'text';
      }
      return 'text';
    }
    case 'json':
    case 'jsonb':
      return dialect === 'postgres' ? 'jsonb' : 'json';
    case 'integer':
      return dialect === 'mysql' ? 'int' : 'integer';
    case 'bigInteger':
      return 'bigint';
    case 'double':
      if (dialect === 'sqlite') return 'float';
      return dialect === 'postgres' ? 'double precision' : 'double';
    case 'float':
      if (dialect === 'postgres') return 'real';
      return dialect === 'mysql' ? 'float(8, 2)' : 'float';
    case 'decimal': {
      const [precision = 8, scale = 2] = args as number[];
      if (dialect === 'sqlite') return 'float';
      return dialect === 'postgres'
        ? `numeric(${precision}, ${scale})`
        : `decimal(${precision},${scale})`;
    }
    case 'date':
      return 'date';
    case 'time': {
      // Knex ignores the precision of `time` on SQLite and Postgres
      if (dialect !== 'mysql') return 'time';
      return opts.precision != null ? `time(${opts.precision})` : 'time';
    }
    case 'datetime':
    case 'timestamp': {
      if (dialect === 'sqlite') return 'datetime';
      const precision = opts.precision != null ? `(${opts.precision})` : '';
      if (dialect === 'postgres') {
        return opts.useTz ? `timestamptz${precision}` : `timestamp${precision}`;
      }
      return type === 'timestamp' ? `timestamp${precision}` : `datetime${precision}`;
    }
    case 'boolean':
      return dialect === 'mysql' ? 'tinyint(1)' : 'boolean';
    case 'vector':
      // pgvector on Postgres; JSON text elsewhere. A raw type, like the others: the vector
      // field (`fields/vector.ts`) already writes the text form Drizzle's `vector` would encode.
      if (dialect === 'postgres') return `vector(${args[0]})`;
      return dialect === 'mysql' ? 'json' : 'text';
    case 'specificType':
      // a column read from the database (schema inspector) with a type Strapi has no name for
      return String(args[0]);
    default:
      throw new Error(`Unsupported column type "${type}" for column "${column.name}"`);
  }
};

/**
 * Turns a Strapi `defaultTo` into a Drizzle default. Raw defaults (`[value, { isRaw: true }]`)
 * become SQL fragments; other values are passed as literals.
 */
const toDefault = (defaultTo: unknown, dialect: OrmDialect): unknown => {
  if (defaultTo == null) {
    return undefined;
  }

  let value: unknown = defaultTo;

  if (Array.isArray(defaultTo)) {
    const [raw, opts] = defaultTo as [unknown, { isRaw?: boolean } | undefined];
    if (opts?.isRaw) {
      return sql.raw(String(raw));
    }
    value = raw;
  }

  // Knex wrote boolean defaults as '0'/'1'. drizzle-kit reads them back as booleans on MySQL
  // (`tinyint(1)`), and as numbers on SQLite.
  if (typeof value === 'boolean' && dialect === 'sqlite') {
    value = value ? 1 : 0;
  }

  // Knex quoted numeric defaults on SQLite and MySQL (`DEFAULT '0'`)
  if (dialect !== 'postgres' && (typeof value === 'number' || typeof value === 'bigint')) {
    return String(value);
  }

  return value;
};

/**
 * SQLite only knows type affinities. drizzle-kit normalises the declared type of an existing
 * column to its affinity name when it introspects a database (`varchar(255)` -> `text(255)`,
 * `datetime` -> `numeric`, `float` -> `real`, ...). Declaring the normalised name keeps the
 * diff empty on databases created by Knex. The affinity, and so SQLite's behaviour, is the same.
 *
 * Mirrors `sqlTypeFrom` in drizzle-kit's SQLite introspection.
 */
const startsWithAny = (value: string, prefixes: string[]) =>
  prefixes.some((prefix) => value.startsWith(prefix));

export const normalizeSqliteType = (type: string): string => {
  const lowered = type.toLowerCase();

  if (
    startsWithAny(lowered, [
      'int',
      'tinyint',
      'smallint',
      'mediumint',
      'bigint',
      'unsigned big int',
    ])
  ) {
    return 'integer';
  }

  if (
    startsWithAny(lowered, [
      'character',
      'varchar',
      'varying character',
      'national varying character',
      'nchar',
      'native character',
      'nvarchar',
      'text',
      'clob',
    ])
  ) {
    const length = lowered.match(/\d+/);
    return length ? `text(${length[0]})` : 'text';
  }

  if (lowered.startsWith('blob')) return 'blob';
  if (startsWithAny(lowered, ['real', 'double', 'double precision', 'float'])) return 'real';
  if (startsWithAny(lowered, ['numeric', 'decimal', 'boolean', 'date', 'datetime']))
    return 'numeric';

  return type;
};

type AnyColumnBuilder = {
  notNull(): AnyColumnBuilder;
  default(value: unknown): AnyColumnBuilder;
  primaryKey(...args: unknown[]): AnyColumnBuilder;
};

const rawType = <T extends (...args: any[]) => any>(
  customType: T,
  dataType: string,
  options: Record<string, unknown> = {}
) => customType({ dataType: () => dataType, ...options })();

/**
 * Some types are serialised differently in JSON, where RQB reads nested relations, than the
 * driver returns them for a plain select: `bigint` becomes a JSON number that loses precision,
 * and MySQL gives `time` six fraction digits. Those are selected as text inside JSON, which is
 * what the drivers return for them (`bigNumberStrings` on MySQL).
 */
const castInJson = {
  forJsonSelect: (identifier: SQL, tag: typeof sql) => tag`cast(${identifier} as char)`,
};
const jsonOptions = (type: string, dialect: OrmDialect) => {
  if (dialect === 'mysql' && /^(time|bigint)\b/.test(type)) {
    return castInJson;
  }
  if (dialect === 'postgres' && /^bigint\b/.test(type)) {
    return { forJsonSelect: (identifier: SQL, tag: typeof sql) => tag`${identifier}::text` };
  }
  return {};
};

const createColumnBuilder = (column: Column, dialect: OrmDialect): AnyColumnBuilder => {
  const knexType = sqlType(column, dialect);
  const type = knexType !== null && dialect === 'sqlite' ? normalizeSqliteType(knexType) : knexType;

  let builder: AnyColumnBuilder;

  if (type === null) {
    // auto-increment primary key, matching Knex `increments()`
    if (dialect === 'sqlite') {
      builder = sqliteCore.integer().primaryKey({ autoIncrement: true }).notNull() as never;
    } else if (dialect === 'postgres') {
      builder = pgCore.serial().primaryKey() as never;
    } else {
      builder = mysqlCore.int({ unsigned: true }).autoincrement().primaryKey() as never;
    }
    return builder;
  }

  if (dialect === 'mysql' && column.unsigned && ['int', 'bigint'].includes(type)) {
    builder = (
      type === 'int'
        ? mysqlCore.int({ unsigned: true })
        : mysqlCore.bigint({ mode: 'string', unsigned: true })
    ) as never;
  } else if (dialect === 'sqlite') {
    builder = rawType(sqliteCore.customType, type) as never;
  } else if (dialect === 'postgres') {
    builder = rawType(pgCore.customType, type, jsonOptions(type, dialect)) as never;
  } else {
    builder = rawType(
      mysqlCore.customType,
      column.unsigned ? `${type} unsigned` : type,
      jsonOptions(type, dialect)
    ) as never;
  }

  if (column.notNullable === true) {
    builder = builder.notNull();
  }

  const defaultValue = toDefault(column.defaultTo, dialect);
  if (defaultValue !== undefined) {
    builder = builder.default(defaultValue);
  }

  return builder;
};

const tableFactory = (dialect: OrmDialect, schemaName?: string) => {
  if (dialect === 'sqlite') {
    return sqliteCore.sqliteTable as (...args: any[]) => DrizzleTable;
  }
  if (dialect === 'postgres') {
    return (schemaName && schemaName !== 'public'
      ? pgCore.pgSchema(schemaName).table
      : pgCore.pgTable) as unknown as (...args: any[]) => DrizzleTable;
  }
  return mysqlCore.mysqlTable as (...args: any[]) => DrizzleTable;
};

/** pgvector operator class of each metric, for vector indexes */
const VECTOR_OPERATOR_CLASSES = {
  cosine: 'vector_cosine_ops',
  l2: 'vector_l2_ops',
  innerProduct: 'vector_ip_ops',
  l1: 'vector_l1_ops',
} as const;

const coreFor = (dialect: OrmDialect) => {
  if (dialect === 'sqlite') return sqliteCore;
  if (dialect === 'postgres') return pgCore;
  return mysqlCore;
};

/**
 * Indexes and constraints of a table, expressed with Drizzle's extra-config builders.
 * Primary keys on an `increments` column are declared on the column itself.
 */
const createExtraConfig =
  (table: Table, dialect: OrmDialect, getTable: (name: string) => DrizzleTable) =>
  (columns: Record<string, unknown>) => {
    const core = coreFor(dialect) as any;
    const extras: unknown[] = [];

    const cols = (names: string[]) => names.map((name) => columns[name]);
    const incrementsColumns = new Set(
      table.columns.filter((c) => c.type === 'increments').map((c) => c.name)
    );

    // MySQL creates an index named after each foreign key. Strapi gives its FK indexes the FK's
    // name, so on MySQL they are the same index, and drizzle-kit ignores it when introspecting.
    const fkNames = new Set(table.foreignKeys.map((fk) => fk.name));

    for (const index of table.indexes as Index[]) {
      const [first, ...rest] = cols(index.columns);

      if (dialect === 'mysql' && !index.type && fkNames.has(index.name)) {
        continue;
      }

      // Approximate nearest neighbour indexes exist with pgvector only; other databases scan
      if (index.vector) {
        if (dialect === 'postgres') {
          const { method = 'hnsw', metric = 'cosine' } = index.vector;
          extras.push(
            core.index(index.name).using(method, (first as any).op(VECTOR_OPERATOR_CLASSES[metric]))
          );
        }
        continue;
      }

      if (index.type === 'primary') {
        if (index.columns.every((name) => incrementsColumns.has(name))) {
          continue;
        }
        extras.push(core.primaryKey({ name: index.name, columns: cols(index.columns) }));
      } else if (index.type === 'unique') {
        // Knex created a unique constraint on Postgres and a unique index elsewhere
        extras.push(
          dialect === 'postgres'
            ? core.unique(index.name).on(first, ...rest)
            : core.uniqueIndex(index.name).on(first, ...rest)
        );
      } else {
        extras.push(core.index(index.name).on(first, ...rest));
      }
    }

    for (const fk of table.foreignKeys as ForeignKey[]) {
      let builder = core.foreignKey({
        name: fk.name,
        columns: cols(fk.columns),
        foreignColumns: fk.referencedColumns.map(
          (name) => (getTable(fk.referencedTable) as any)[name]
        ),
      });

      if (fk.onDelete) builder = builder.onDelete(fk.onDelete.toLowerCase());
      if (fk.onUpdate) builder = builder.onUpdate(fk.onUpdate.toLowerCase());

      extras.push(builder);
    }

    return extras;
  };

export const buildDrizzleTables = (schema: Schema, options: BuildTablesOptions): DrizzleTables => {
  const { dialect, schemaName } = options;
  const createTable = tableFactory(dialect, schemaName);
  const tables: DrizzleTables = {};

  // Foreign keys reference other tables lazily (extra config runs after all tables exist).
  const getTable = (name: string) => {
    const table = tables[name];
    if (!table) {
      throw new Error(`Foreign key references unknown table "${name}"`);
    }
    return table;
  };

  for (const table of schema.tables) {
    const columns: Record<string, AnyColumnBuilder> = {};

    for (const column of table.columns) {
      columns[column.name] = createColumnBuilder(column, dialect);
    }

    // Drizzle builders take the db name from the key when none is given.
    tables[table.name] = createTable(
      table.name,
      columns,
      createExtraConfig(table, dialect, getTable)
    );
  }

  return tables;
};
