import createDebug from 'debug';

import createSchemaBuilder from './builder';
import createSchemaDiff from './diff';
import createSchemaStorage from './storage';
import { metadataToSchema } from './schema';
import { createRenameHelpers } from './rename-helpers';
import {
  createSchemaSync,
  isOptionalStatement,
  type ProtectedTable,
  type SchemaSync,
} from '../orm/sync';
import type { OrmDialect } from '../orm/tables';

import type { Schema, SchemaDiff } from './types';
import type { RenameHelpers } from './rename-helpers';
import type { Database } from '..';

export type * from './types';
export type { AttributeRenameHandler, AttributeRenames, RenameHelpers } from './rename-helpers';

const debug = createDebug('strapi::database');

export interface SchemaProvider extends RenameHelpers {
  builder: ReturnType<typeof createSchemaBuilder>;
  schemaDiff: ReturnType<typeof createSchemaDiff>;
  schemaStorage: ReturnType<typeof createSchemaStorage>;
  sync(): Promise<SchemaDiff['status']>;
  syncSchema(): Promise<SchemaDiff['status']>;
  reset(): Promise<void>;
  create(): Promise<void>;
  drop(): Promise<void>;
  schema: Schema;
}

interface State {
  schema?: Schema;
}

const ORM_DIALECTS: Record<string, OrmDialect> = {
  sqlite: 'sqlite',
  postgres: 'postgres',
  mysql: 'mysql',
};

export const createSchemaProvider = (db: Database): SchemaProvider => {
  const state: State = {};

  const getSchemaSync = (): SchemaSync => {
    const dialect = ORM_DIALECTS[db.dialect.client];
    if (!dialect) {
      throw new Error(`Unsupported database client ${db.dialect.client}`);
    }

    return createSchemaSync({
      dialect,
      schemaName: db.getSchemaName(),
      allowDataLoss: db.config.settings?.forceMigration === true,
    });
  };

  /**
   * Runs the statements planned by the schema sync. Postgres DDL is transactional, so a failing
   * statement leaves the schema untouched there; MySQL commits DDL implicitly, and SQLite's
   * table rebuilds toggle `PRAGMA foreign_keys`, which can't change inside a transaction.
   */
  const applyStatements = async (statements: string[]) => {
    if (statements.length === 0) {
      return;
    }

    await db.dialect.startSchemaUpdate();
    try {
      if (db.dialect.client === 'postgres') {
        await db.connection.transaction(async (trx) => {
          for (const statement of statements) {
            debug(statement);
            await trx.raw(statement);
          }
        });
      } else {
        for (const statement of statements) {
          debug(statement);
          try {
            await db.connection.raw(statement);
          } catch (error) {
            // MySQL: "Can't DROP ...; check that column/key exists"
            const missing = (error as { errno?: number }).errno === 1091;
            if (!isOptionalStatement(statement) || !missing) {
              throw error;
            }
          }
        }
      }
    } finally {
      await db.dialect.endSchemaUpdate();
    }
  };

  /**
   * Vector columns need the pgvector extension on Postgres. It is created if it is missing, which
   * needs the CREATE privilege on the database; otherwise an administrator has to create it.
   */
  const enableVectorExtension = async (schema: Schema) => {
    const hasVectors = schema.tables.some((table) =>
      table.columns.some((column) => column.type === 'vector')
    );
    if (db.dialect.client !== 'postgres' || !hasVectors) {
      return;
    }

    try {
      await db.connection.raw('CREATE EXTENSION IF NOT EXISTS vector');
    } catch (error) {
      throw new Error(
        `Vector attributes need the pgvector extension, which could not be enabled: ${
          error instanceof Error ? error.message : String(error)
        }. Install pgvector on the database server, or have an administrator run "CREATE EXTENSION vector".`
      );
    }
  };

  /**
   * Tables that Enterprise Edition features ask to keep when they leave the schema (core store
   * key `persisted_tables`), for example after a downgrade to Community Edition.
   */
  const readPersistedTables = async (): Promise<ProtectedTable[]> => {
    if (!(await db.getSchemaConnection().hasTable('strapi_core_store_settings'))) {
      return [];
    }

    // with the table name, the connection applies the configured schema
    const row = await db
      .getConnection('strapi_core_store_settings')
      .select('value')
      .where({ key: 'core_persisted_tables' })
      .first();

    if (!row?.value) {
      return [];
    }

    const value: Array<string | ProtectedTable> = JSON.parse(row.value) ?? [];
    return value.map((table) => (typeof table === 'string' ? { name: table } : table));
  };

  /** Tables of `schema` that exist in the database, as the database describes them */
  const readManagedTables = async (schema: Schema): Promise<Schema> => {
    const names = new Set(schema.tables.map((table) => table.name));
    const databaseSchema = await db.dialect.schemaInspector.getSchema();

    return { tables: databaseSchema.tables.filter((table) => names.has(table.name)) };
  };

  /**
   * The stored schema, brought in line with the tables that exist: what a migration renamed or
   * dropped since the last sync is taken out, and what it created under a name the new schema
   * uses is added, with its definition from the new schema. Otherwise the plan would drop what is
   * no longer there and create what already is. The database only tells which tables, columns,
   * indexes and foreign keys exist: the schema inspector does not read back every detail of a
   * definition (auto-increment primary keys, for one).
   */
  const reconcileWithDatabase = async (stored: Schema, schema: Schema): Promise<Schema> => {
    const live = await db.dialect.schemaInspector.getSchema();
    const liveTables = new Map(live.tables.map((table) => [table.name, table]));
    const storedTables = new Map(stored.tables.map((table) => [table.name, table]));

    const merge = <T extends { name: string }>(previous: T[], existing: T[], target: T[]): T[] => {
      const exists = new Set(existing.map((item) => item.name));
      const known = new Set(previous.map((item) => item.name));
      return [
        ...previous.filter((item) => exists.has(item.name)),
        ...target.filter((item) => exists.has(item.name) && !known.has(item.name)),
      ];
    };

    const empty = { columns: [], indexes: [], foreignKeys: [] };
    const tables = [
      ...stored.tables,
      ...schema.tables.filter((table) => !storedTables.has(table.name)),
    ]
      .filter((table) => liveTables.has(table.name))
      .map((table) => {
        const existing = liveTables.get(table.name)!;
        const previous = storedTables.get(table.name) ?? { ...table, ...empty };
        const target = schema.tables.find((t) => t.name === table.name) ?? empty;
        return {
          ...previous,
          columns: merge(previous.columns, existing.columns, target.columns),
          indexes: merge(previous.indexes, existing.indexes, target.indexes),
          foreignKeys: merge(previous.foreignKeys, existing.foreignKeys, target.foreignKeys),
        };
      });

    return { tables };
  };

  return {
    get schema() {
      if (!state.schema) {
        debug('Converting metadata to database schema');
        state.schema = metadataToSchema(db.metadata);
      }

      return state.schema;
    },
    builder: createSchemaBuilder(db),
    schemaDiff: createSchemaDiff(db),
    schemaStorage: createSchemaStorage(db),

    // Guarded, logged runtime helpers for generated rename migrations
    // (`db.schema.renameColumn(knex, …)` etc.). See rename-helpers.ts.
    ...createRenameHelpers({ db }),

    /**
     * Drops the database schema
     */
    async drop() {
      debug('Dropping database schema');

      const DBSchema = await db.dialect.schemaInspector.getSchema();
      await this.builder.dropSchema(DBSchema);
    },

    /**
     * Creates the database schema
     */
    async create() {
      debug('Created database schema');
      await applyStatements(await getSchemaSync().plan(undefined, this.schema));
    },

    /**
     * Resets the database schema
     */
    async reset() {
      debug('Resetting database schema');
      await this.drop();
      await this.create();
    },

    async syncSchema(): Promise<SchemaDiff['status']> {
      debug('Synchronizing database schema');

      // The previous schema is the one Strapi stored after its last sync, reconciled with the
      // tables that exist (migrations may have changed them since). Without one (a new
      // database, or one whose schema table was emptied), the tables that already exist are read
      // from the database, restricted to the tables Strapi manages, so they are not created twice.
      const storedSchema = await this.schemaStorage.read();
      const previousSchema = storedSchema
        ? await reconcileWithDatabase(storedSchema.schema, this.schema)
        : await readManagedTables(this.schema);

      const statements = await getSchemaSync().plan(previousSchema, this.schema, {
        protectedTables: await readPersistedTables(),
      });

      if (statements.length > 0) {
        await enableVectorExtension(this.schema);
      }
      await applyStatements(statements);
      await this.schemaStorage.add(this.schema);

      return statements.length > 0 ? 'CHANGED' : 'UNCHANGED';
    },

    // TODO: support options to migrate softly or forcefully
    // TODO: support option to disable auto migration & run a CLI command instead to avoid doing it at startup
    // TODO: Allow keeping extra indexes / extra tables / extra columns (globally or on a per table basis)
    async sync(): Promise<SchemaDiff['status']> {
      return db.runInPhase('schema sync', async () => {
        if (await db.migrations.shouldRun()) {
          debug('Found migrations to run');
          await db.migrations.up();

          return this.syncSchema();
        }

        const oldSchema = await this.schemaStorage.read();

        if (!oldSchema) {
          debug('Schema not persisted yet');
          return this.syncSchema();
        }

        const { hash: oldHash } = oldSchema;
        const hash = await this.schemaStorage.hashSchema(this.schema);

        if (oldHash !== hash) {
          debug('Schema changed');

          return this.syncSchema();
        }

        debug('Schema unchanged');

        return 'UNCHANGED';
      });
    },
  };
};
