import createDebug from 'debug';
import { sql } from '../utils/sql';

import createSchemaBuilder from './builder';
import createSchemaDiff from './diff';
import createSchemaStorage from './storage';
import { metadataToSchema } from './schema';
import { createRenameHelpers } from './rename-helpers';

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

/**
 * Vector columns need the pgvector extension on postgres. It is created if it is missing, which
 * needs a role allowed to create extensions (or an extension that is already there).
 */
const ensureVectorSupport = async (db: Database, schema: Schema) => {
  const hasVectors = schema.tables.some((table) =>
    table.columns.some((column) => column.type === 'vector')
  );

  if (!hasVectors) {
    return;
  }

  if (db.dialect.client !== 'postgres') {
    return;
  }

  try {
    await db.connection.execute(sql`create extension if not exists vector`);
  } catch (error) {
    throw new Error(
      `Vector attributes need the pgvector extension, which could not be enabled: ${
        error instanceof Error ? error.message : String(error)
      }. Install pgvector on the database server, or have an administrator run "CREATE EXTENSION vector".`
    );
  }
};

export const createSchemaProvider = (db: Database): SchemaProvider => {
  const state: State = {};

  return {
    get schema() {
      if (!state.schema) {
        debug('Converting metadata to database schema');
        state.schema = metadataToSchema(db.metadata, { client: db.dialect.client });
      }

      return state.schema;
    },
    builder: createSchemaBuilder(db),
    schemaDiff: createSchemaDiff(db),
    schemaStorage: createSchemaStorage(db),

    // Guarded, logged runtime helpers for generated rename migrations
    // (`db.schema.renameColumn(trx, …)` etc.). See rename-helpers.ts.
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
      await ensureVectorSupport(db, this.schema);
      await this.builder.createSchema(this.schema);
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

      const databaseSchema = await db.dialect.schemaInspector.getSchema();
      const storedSchema = await this.schemaStorage.read();

      /*
        3way diff - DB schema / previous metadataSchema / new metadataSchema

        - When something doesn't exist in the previous metadataSchema -> It's not tracked by us and should be ignored
        - If no previous metadataSchema => use new metadataSchema so we start tracking them and ignore everything else
        - Apply this logic to Tables / Columns / Indexes / FKs ...
        - Handle errors (indexes or fks on incompatible stuff ...)

      */

      const { status, diff } = await this.schemaDiff.diff({
        previousSchema: storedSchema?.schema,
        databaseSchema,
        userSchema: this.schema,
      });

      if (status === 'CHANGED') {
        await ensureVectorSupport(db, this.schema);
        await this.builder.updateSchema(diff);
      }

      await this.schemaStorage.add(this.schema);

      return status;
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
