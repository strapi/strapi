import createDebug from 'debug';

import createSchemaBuilder from './builder';
import createSchemaDiff from './diff';
import createSchemaStorage from './storage';
import { metadataToSchema } from './schema';
import { createRenameHelpers } from './rename-helpers';
import {
  SYNC_MIGRATION_LOCK_NAME,
  assertMigrationLockHeld,
  isMigrationLockEnabled,
  runWithSyncMigrationLock,
} from '../dialects/migration-lock';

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

export const createSchemaProvider = (db: Database): SchemaProvider => {
  const state: State = {};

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
        assertMigrationLockHeld(db, SYNC_MIGRATION_LOCK_NAME);
        await this.builder.updateSchema(diff);
      }

      await this.schemaStorage.add(this.schema);
      assertMigrationLockHeld(db, SYNC_MIGRATION_LOCK_NAME);

      return status;
    },

    // TODO: support options to migrate softly or forcefully
    // TODO: support option to disable auto migration & run a CLI command instead to avoid doing it at startup
    // TODO: Allow keeping extra indexes / extra tables / extra columns (globally or on a per table basis)
    async sync(): Promise<SchemaDiff['status']> {
      return db.runInPhase('schema sync', async () => {
        let cachedHash: string | undefined;
        const getHash = () => {
          cachedHash ??= this.schemaStorage.hashSchema(this.schema);
          return cachedHash;
        };

        // When migration locking is enabled, fast-path steady-state boots so we avoid
        // opening a lock connection when no migrations are pending and the persisted
        // schema hash already matches.
        if (isMigrationLockEnabled(db) && !(await db.migrations.shouldRun())) {
          const oldSchema = await this.schemaStorage.read();
          if (oldSchema && oldSchema.hash === getHash()) {
            debug('Schema unchanged');
            return 'UNCHANGED';
          }
        }

        return runWithSyncMigrationLock(db, SYNC_MIGRATION_LOCK_NAME, async () => {
          if (await db.migrations.shouldRun()) {
            debug('Found migrations to run');
            await db.migrations.up();

            assertMigrationLockHeld(db, SYNC_MIGRATION_LOCK_NAME);
            return this.syncSchema();
          }

          const oldSchema = await this.schemaStorage.read();

          if (!oldSchema) {
            debug('Schema not persisted yet');
            return this.syncSchema();
          }

          if (oldSchema.hash !== getHash()) {
            debug('Schema changed');

            return this.syncSchema();
          }

          debug('Schema unchanged');

          return 'UNCHANGED';
        });
      });
    },
  };
};
