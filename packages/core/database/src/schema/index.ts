import createDebug from 'debug';

import createSchemaBuilder from './builder';
import createSchemaDiff from './diff';
import createSchemaStorage from './storage';
import { metadataToSchema } from './schema';
import { createRenameHelpers } from './rename-helpers';

import type { Schema, SchemaDiff } from './types';
import type { RenameHelpers } from './rename-helpers';
import type { MigrationMeta } from '../migrations';
import type { Database } from '..';

export type * from './types';
export type { AttributeRenameHandler, AttributeRenames, RenameHelpers } from './rename-helpers';

const debug = createDebug('strapi::database');

export interface SchemaSyncOptions {
  /** Skip running pending migrations before diffing and applying schema changes. */
  skipMigrations?: boolean;
}

export interface SchemaCheckStatusOptions {
  /** Introspect the live database and attach a structured schema diff. */
  includeDiff?: boolean;
}

export interface SchemaSyncStatus {
  inSync: boolean;
  schemaInitialized: boolean;
  schemaChanged: boolean;
  storedHash: string | null;
  currentHash: string;
  pendingMigrations: {
    user: MigrationMeta[];
    internal: MigrationMeta[];
  };
  diff?: SchemaDiff['diff'];
}

export interface SchemaProvider extends RenameHelpers {
  builder: ReturnType<typeof createSchemaBuilder>;
  schemaDiff: ReturnType<typeof createSchemaDiff>;
  schemaStorage: ReturnType<typeof createSchemaStorage>;
  sync(options?: SchemaSyncOptions): Promise<SchemaDiff['status']>;
  syncSchema(): Promise<SchemaDiff['status']>;
  checkStatus(options?: SchemaCheckStatusOptions): Promise<SchemaSyncStatus>;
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
        await this.builder.updateSchema(diff);
      }

      await this.schemaStorage.add(this.schema);

      return status;
    },

    async checkStatus(options: SchemaCheckStatusOptions = {}): Promise<SchemaSyncStatus> {
      const [migrationsStatus, storedSchema] = await Promise.all([
        db.migrations.status(),
        this.schemaStorage.readReadOnly(),
      ]);

      const currentHash = this.schemaStorage.hashSchema(this.schema);
      const schemaInitialized = storedSchema !== null;
      const storedHash = storedSchema?.hash ?? null;
      const schemaChanged = !schemaInitialized || storedHash !== currentHash;

      let diff: SchemaDiff['diff'] | undefined;
      if (options.includeDiff) {
        const databaseSchema = await db.dialect.schemaInspector.getSchema();
        const computed = await this.schemaDiff.diff({
          previousSchema: storedSchema?.schema,
          databaseSchema,
          userSchema: this.schema,
        });
        diff = computed.diff;
      }

      const inSync =
        schemaInitialized &&
        !schemaChanged &&
        migrationsStatus.user.pending.length === 0 &&
        migrationsStatus.internal.pending.length === 0;

      return {
        inSync,
        schemaInitialized,
        schemaChanged,
        storedHash,
        currentHash,
        pendingMigrations: {
          user: migrationsStatus.user.pending,
          internal: migrationsStatus.internal.pending,
        },
        ...(diff ? { diff } : {}),
      };
    },

    // TODO: support options to migrate softly or forcefully
    // TODO: Allow keeping extra indexes / extra tables / extra columns (globally or on a per table basis)
    async sync(options: SchemaSyncOptions = {}): Promise<SchemaDiff['status']> {
      return db.runInPhase('schema sync', async () => {
        if (!options.skipMigrations && (await db.migrations.shouldRun())) {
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
