export type MigrationDialect = 'sqlite' | 'postgres' | 'mysql';

export type MigrationColumnType =
  | 'increments'
  | 'integer'
  | 'bigInteger'
  | 'float'
  | 'decimal'
  | 'string'
  | 'text'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'time'
  | 'timestamp'
  | 'json'
  | 'jsonb'
  | 'uuid';

export interface MigrationRawDefault {
  raw: string;
}

export interface MigrationColumnDefinition {
  type: MigrationColumnType;
  /** Optional type arguments, e.g. `[255]` for string or `[10, 2]` for decimal. */
  args?: unknown[];
  /** Defaults to `true` (nullable) unless explicitly set to `false`. */
  nullable?: boolean;
  /** Default value for the column. Pass `{ raw: '...' }` for raw SQL expressions. */
  defaultTo?: unknown | MigrationRawDefault;
  unsigned?: boolean;
  primary?: boolean;
  unique?: boolean;
}

export interface MigrationForeignKeyDefinition {
  columns: string[];
  referencedTable: string;
  referencedColumns: string[];
  name?: string;
  onDelete?: string;
  onUpdate?: string;
}

export interface MigrationIndexOptions {
  name?: string;
  unique?: boolean;
}

export interface MigrationTableBuilder {
  increments(name?: string): this;
  column(name: string, definition: MigrationColumnDefinition): this;
  timestamps(): this;
  primary(columns: string[], options?: { name?: string }): this;
  index(columns: string[], options?: { name?: string }): this;
  unique(columns: string[], options?: { name?: string }): this;
  foreignKey(definition: MigrationForeignKeyDefinition): this;
}

export interface MigrationSchemaClient {
  hasTable(tableName: string): Promise<boolean>;
  hasColumn(tableName: string, columnName: string): Promise<boolean>;
  createTable(tableName: string, build: (table: MigrationTableBuilder) => void): Promise<void>;
  dropTable(tableName: string, options?: { ifExists?: boolean }): Promise<void>;
  renameTable(from: string, to: string, options?: { comment?: string }): Promise<boolean>;
  addColumn(
    tableName: string,
    columnName: string,
    definition: MigrationColumnDefinition
  ): Promise<void>;
  alterColumn(
    tableName: string,
    columnName: string,
    definition: MigrationColumnDefinition
  ): Promise<void>;
  dropColumn(tableName: string, columnName: string): Promise<void>;
  renameColumn(
    tableName: string,
    from: string,
    to: string,
    options?: { comment?: string }
  ): Promise<boolean>;
  addIndex(tableName: string, columns: string[], options?: MigrationIndexOptions): Promise<void>;
  dropIndex(tableName: string, columns: string[], options?: MigrationIndexOptions): Promise<void>;
  addForeignKey(tableName: string, definition: MigrationForeignKeyDefinition): Promise<void>;
  dropForeignKey(tableName: string, columns: string[], options?: { name?: string }): Promise<void>;
}

export interface MigrationDataClient {
  selectRows<TRow extends Record<string, unknown> = Record<string, unknown>>(
    tableName: string,
    options?: {
      columns?: string[];
      where?: Record<string, unknown>;
      limit?: number;
      offset?: number;
    }
  ): Promise<TRow[]>;
  insertRows(
    tableName: string,
    rows: Record<string, unknown> | Record<string, unknown>[]
  ): Promise<void>;
  updateRows(
    tableName: string,
    options: {
      where: Record<string, unknown>;
      set: Record<string, unknown>;
    }
  ): Promise<number>;
  renameRows(
    tableName: string,
    options: {
      where: Record<string, string>;
      set: Record<string, string>;
      guardColumn?: string;
      comment?: string;
    }
  ): Promise<boolean>;
  deleteRows(tableName: string, where: Record<string, unknown>): Promise<number>;
  applyAttributeRenames(
    renames: Record<string, Record<string, string>>,
    options?: { comment?: string }
  ): Promise<boolean>;
}

export interface MigrationLogger {
  info(message: string | Record<string, unknown>): void;
  warn(message: string | Record<string, unknown>): void;
  error(message: string | Record<string, unknown>): void;
  debug(message: string | Record<string, unknown>): void;
}

export interface MigrationContext {
  readonly dialect: MigrationDialect;
  readonly schema: MigrationSchemaClient;
  readonly data: MigrationDataClient;
  readonly logger: MigrationLogger;
  raw(sql: string, bindings?: unknown[]): Promise<unknown>;
}

export type StrapiMigrationHandler = (ctx: MigrationContext) => Promise<void> | void;

export interface StrapiMigrationDefinition {
  up: StrapiMigrationHandler;
  down?: StrapiMigrationHandler;
}

export const STRAPI_MIGRATION_VERSION = 2 as const;

export interface StrapiMigration extends StrapiMigrationDefinition {
  readonly __strapiMigrationVersion: typeof STRAPI_MIGRATION_VERSION;
}

/**
 * Defines an engine-agnostic Strapi database migration.
 *
 * Migrations defined with `defineMigration` receive a portable `MigrationContext`
 * (`schema`, `data`, `raw`, `dialect`, `logger`) instead of a raw Knex handle, so
 * they run consistently across SQLite, PostgreSQL, and MySQL/MariaDB and remain
 * compatible across future database-layer changes.
 */
export const defineMigration = (definition: StrapiMigrationDefinition): StrapiMigration => {
  if (!definition || typeof definition.up !== 'function') {
    throw new Error('defineMigration() requires an object with an `up(ctx)` function');
  }

  if (definition.down !== undefined && typeof definition.down !== 'function') {
    throw new Error('defineMigration() expects `down` to be a function when provided');
  }

  return {
    ...definition,
    __strapiMigrationVersion: STRAPI_MIGRATION_VERSION,
  };
};

export const isStrapiMigration = (value: unknown): value is StrapiMigration => {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Partial<StrapiMigration>).__strapiMigrationVersion === STRAPI_MIGRATION_VERSION &&
    typeof (value as Partial<StrapiMigration>).up === 'function'
  );
};
