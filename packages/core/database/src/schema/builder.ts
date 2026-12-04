import { castArray } from 'lodash';
import createDebug from 'debug';
import { sql } from 'drizzle-orm';

import type { Database } from '..';
import type { Executor } from '../connection';
import { raw } from '../utils/sql';
import * as ddl from './ddl';
import type { Schema, Table, SchemaDiff, TableDiff, ForeignKey, Index, Column } from './types';

const debug = createDebug('strapi::database');

export default (db: Database) => {
  const helpers = createHelpers(db);

  return {
    /**
     * Creates schema in DB
     */
    async createSchema(schema: Schema) {
      await db.transaction(async ({ trx }) => {
        await this.createTables(schema.tables, trx);
      });
    },

    /**
     * Creates a list of tables in a schema
     */
    async createTables(tables: Table[], trx: Executor) {
      for (const table of tables) {
        debug(`Creating table: ${table.name}`);
        await helpers.createTable(trx, table);
      }

      // create FKs once all the tables exist
      for (const table of tables) {
        debug(`Creating table foreign keys: ${table.name}`);
        await helpers.createTableForeignKeys(trx, table);
      }
    },
    /**
     * Drops schema from DB
     */
    async dropSchema(schema: Schema, { dropDatabase = false } = {}) {
      if (dropDatabase) {
        // TODO: drop database & return as it will drop everything
        return;
      }

      await db.transaction(async ({ trx }) => {
        // Postgres refuses to drop a table another table still references.
        // Drop Strapi's own foreign keys first instead of CASCADE, which would
        // also remove views and constraints Strapi does not manage.
        if (db.dialect.client === 'postgres') {
          for (const table of schema.tables) {
            await helpers.dropTableForeignKeys(trx, table);
          }
        }

        for (const table of schema.tables.reverse()) {
          await helpers.dropTable(trx, table);
        }
      });
    },

    /**
     * Applies a schema diff update in the DB
     */
    // TODO: implement force option to disable removal in DB
    async updateSchema(schemaDiff: SchemaDiff['diff']) {
      const forceMigration = db.config.settings?.forceMigration;

      await db.dialect.startSchemaUpdate();

      // Pre-fetch metadata for all updated tables
      const existingMetadata: Record<string, { indexes: Index[]; foreignKeys: ForeignKey[] }> = {};
      const columnTypes: Record<string, Record<string, string | null>> = {};

      for (const table of schemaDiff.tables.updated) {
        existingMetadata[table.name] = {
          indexes: await db.dialect.schemaInspector.getIndexes(table.name),
          foreignKeys: await db.dialect.schemaInspector.getForeignKeys(table.name),
        };

        // Pre-fetch column types for PostgreSQL to avoid transaction timeouts
        if (db.config.connection.client === 'postgres') {
          columnTypes[table.name] = {};
          for (const updatedColumn of table.columns.updated) {
            columnTypes[table.name][updatedColumn.name] = await helpers.getCurrentColumnType(
              table.name,
              updatedColumn.name
            );
          }
        }
      }

      try {
        await db.transaction(async ({ trx }) => {
          await this.createTables(schemaDiff.tables.added, trx);

          if (forceMigration) {
            // drop all delete table foreign keys then delete the tables
            for (const table of schemaDiff.tables.removed) {
              debug(`Removing table foreign keys: ${table.name}`);
              await helpers.dropTableForeignKeys(trx, table);
            }

            // Tables that stay can still reference a table that is about to be
            // dropped. Remove those constraints first. CASCADE would also drop
            // views and foreign keys Strapi does not manage.
            if (db.dialect.client === 'postgres') {
              for (const table of schemaDiff.tables.updated) {
                const blocking = [
                  ...(table.foreignKeys?.removed ?? []),
                  ...(table.foreignKeys?.updated ?? []).map((foreignKey) => foreignKey.object),
                ];

                if (blocking.length === 0) {
                  continue;
                }

                await helpers.dropTableForeignKeys(trx, {
                  name: table.name,
                  foreignKeys: blocking,
                } as Table);
              }
            }

            for (const table of schemaDiff.tables.removed) {
              debug(`Removing table: ${table.name}`);
              await helpers.dropTable(trx, table);
            }
          }

          for (const table of schemaDiff.tables.updated) {
            debug(`Updating table: ${table.name}`);

            // Handle special type conversions before standard alterations
            await helpers.handleSpecialTypeConversions(trx, table, columnTypes[table.name] || {});

            const { indexes, foreignKeys } = existingMetadata[table.name];
            await helpers.alterTable(trx, table, { indexes, foreignKeys });
          }
        });
      } finally {
        await db.dialect.endSchemaUpdate();
      }
    },
  };
};

const createHelpers = (db: Database) => {
  const client = db.dialect.client;
  const forceMigration = () => db.config.settings?.forceMigration;

  /**
   * Creates a table in a database
   */
  const createTable = async (trx: Executor, table: Table) => {
    await ddl.runAll(trx, ddl.createTable(db, table, { inlineForeignKeys: client === 'sqlite' }));
  };

  /**
   * Drops a table from a database
   */
  const dropTable = async (trx: Executor, table: Table) => {
    if (!forceMigration()) {
      return;
    }

    await trx.execute(ddl.dropTable(db, table.name));
  };

  /**
   * Creates a table foreign keys constraints (SQLite declares them in CREATE TABLE)
   */
  const createTableForeignKeys = async (trx: Executor, table: Table) => {
    if (client === 'sqlite') {
      return;
    }

    for (const foreignKey of table.foreignKeys || []) {
      await trx.execute(ddl.addForeignKey(db, table.name, foreignKey));
    }
  };

  /**
   * Postgres DROP CONSTRAINT fails when the constraint is already gone.
   * Schema metadata is loaded before the update, so an earlier statement in
   * the same migration may already have removed it.
   */
  const dropForeignKeyIfExists = async (
    trx: Executor,
    tableName: string,
    constraintName: string
  ) => {
    await trx.execute(
      sql`ALTER TABLE ${db.table(tableName)} DROP CONSTRAINT IF EXISTS ${sql.identifier(constraintName)}`
    );
  };

  /**
   * Drops a table foreign keys constraints
   */
  const dropTableForeignKeys = async (trx: Executor, table: Table) => {
    if (!forceMigration()) {
      return;
    }

    if (client === 'postgres') {
      for (const foreignKey of table.foreignKeys || []) {
        await dropForeignKeyIfExists(trx, table.name, foreignKey.name);
      }
      return;
    }

    // SQLite foreign keys go away with their table
    if (client === 'sqlite') {
      return;
    }

    for (const foreignKey of table.foreignKeys || []) {
      await trx.execute(ddl.dropForeignKey(db, table.name, foreignKey.name));
    }
  };

  /**
   * SQLite can add columns and indexes in place. Anything else rebuilds the table.
   */
  const sqliteNeedsRebuild = (table: TableDiff['diff']) =>
    table.columns.updated.length > 0 ||
    (forceMigration() && table.columns.removed.length > 0) ||
    table.foreignKeys.added.length > 0 ||
    table.foreignKeys.updated.length > 0 ||
    (forceMigration() && table.foreignKeys.removed.length > 0) ||
    table.columns.added.some(
      (column) =>
        column.type === 'increments' ||
        (column.notNullable === true &&
          (column.defaultTo === null || column.defaultTo === undefined))
    );

  /**
   * Rebuilds a SQLite table to match the diff: the target definition is what the diff keeps,
   * changes and adds. Indexes the diff does not know (created by hand) are kept.
   */
  const rebuildSqliteTable = async (trx: Executor, table: TableDiff['diff']) => {
    const force = forceMigration();
    const columns: Column[] = [
      ...table.columns.unchanged,
      ...table.columns.updated.map((column) => column.object),
      ...(force ? [] : table.columns.removed),
      ...table.columns.added,
    ];
    const indexes: Index[] = [
      ...table.indexes.unchanged,
      ...table.indexes.updated.map((index) => index.object),
      ...(force ? [] : table.indexes.removed),
      ...table.indexes.added,
    ];
    const foreignKeys: ForeignKey[] = [
      ...table.foreignKeys.unchanged,
      ...table.foreignKeys.updated.map((foreignKey) => foreignKey.object),
      ...(force ? [] : table.foreignKeys.removed),
      ...table.foreignKeys.added,
    ];

    const known = new Set([...indexes, ...table.indexes.removed].map((index) => index.name));
    const { rows: existingIndexes } = await trx.execute<{ name: string; sql: string }>(
      raw(
        `select name, sql from sqlite_master where type = 'index' and tbl_name = ? and sql is not null`,
        [table.name]
      )
    );
    const userIndexes = existingIndexes.filter((index) => !known.has(index.name));

    await ddl.rebuildSqliteTable(db, trx, { name: table.name, columns, indexes, foreignKeys });

    for (const index of userIndexes) {
      try {
        await trx.execute(index.sql);
      } catch (error) {
        // its columns were dropped
        debug(`Index ${index.name} on ${table.name} not recreated: ${String(error)}`);
      }
    }
  };

  /**
   * Alters a database table by applying a set of schema changes including updates to columns, indexes, and foreign keys.
   * This function ensures proper ordering of operations to avoid conflicts (e.g., foreign key errors) and handles
   * MySQL-specific quirks where dropping a foreign key can implicitly drop an associated index.
   */
  const alterTable = async (
    trx: Executor,
    table: TableDiff['diff'],
    existingMetadata: { indexes: Index[]; foreignKeys: ForeignKey[] } = {
      indexes: [],
      foreignKeys: [],
    }
  ) => {
    if (client === 'sqlite' && sqliteNeedsRebuild(table)) {
      debug(`Rebuilding table ${table.name}`);
      await rebuildSqliteTable(trx, table);
      return;
    }

    let existingIndexes = [...existingMetadata.indexes];
    const existingForeignKeys = [...existingMetadata.foreignKeys];

    // Track dropped foreign keys
    const droppedForeignKeyNames: string[] = [];

    if (client === 'postgres') {
      const constraintNames = [
        ...table.foreignKeys.removed.map((foreignKey) => foreignKey.name),
        ...table.foreignKeys.updated.map((foreignKey) => foreignKey.object.name),
      ];

      for (const constraintName of constraintNames) {
        await dropForeignKeyIfExists(trx, table.name, constraintName);
        const index = existingForeignKeys.findIndex(
          (foreignKey) => foreignKey?.name === constraintName
        );
        if (index >= 0) {
          existingForeignKeys.splice(index, 1);
        }
      }
    }

    const dropForeignKey = async (foreignKey: ForeignKey) => {
      // Check if the foreign key exists, and return early if it doesn't
      if (!existingForeignKeys.some((existing) => existing?.name === foreignKey.name)) {
        debug(`Foreign Key ${foreignKey.name} not found in existing foreign keys. Skipping drop.`);
        return;
      }

      await trx.execute(ddl.dropForeignKey(db, table.name, foreignKey.name));
    };

    const dropIndex = async (index: Index) => {
      if (!forceMigration()) {
        return;
      }

      // Check if the index exists in existingIndexes, and return early if it doesn't
      if (!existingIndexes.some((existingIndex) => existingIndex?.name === index.name)) {
        debug(`Index ${index.name} not found in existingIndexes. Skipping drop.`);
        return;
      }

      await ddl.runAll(trx, ddl.dropIndex(db, table.name, index));
    };

    // Drop foreign keys first to avoid foreign key errors in the following steps
    for (const removedForeignKey of table.foreignKeys.removed) {
      debug(`Dropping foreign key ${removedForeignKey.name} on ${table.name}`);
      await dropForeignKey(removedForeignKey);
      droppedForeignKeyNames.push(removedForeignKey.name);
    }

    for (const updatedForeignKey of table.foreignKeys.updated) {
      debug(`Dropping updated foreign key ${updatedForeignKey.name} on ${table.name}`);
      await dropForeignKey(updatedForeignKey.object);
      droppedForeignKeyNames.push(updatedForeignKey.object.name);
    }

    // In MySQL, dropping a foreign key can also implicitly drop an index with the same name
    // Remove dropped foreign keys from existingIndexes for MySQL
    if (client === 'mysql') {
      existingIndexes = existingIndexes.filter(
        (index) => !droppedForeignKeyNames.includes(index.name)
      );
    }

    for (const removedIndex of table.indexes.removed) {
      debug(`Dropping index ${removedIndex.name} on ${table.name}`);
      await dropIndex(removedIndex);
    }

    for (const updatedIndex of table.indexes.updated) {
      debug(`Dropping updated index ${updatedIndex.name} on ${table.name}`);
      await dropIndex(updatedIndex.object);
    }

    // Drop columns after FKs have been removed to avoid FK errors
    if (forceMigration()) {
      for (const removedColumn of table.columns.removed) {
        debug(`Dropping column ${removedColumn.name} on ${table.name}`);
        await trx.execute(ddl.dropColumn(db, table.name, removedColumn.name));
      }
    }

    // Update existing columns
    for (const updatedColumn of table.columns.updated) {
      debug(`Updating column ${updatedColumn.name} on ${table.name}`);
      await ddl.runAll(trx, ddl.alterColumn(db, table.name, updatedColumn.object));
    }

    // Add any new columns
    for (const addedColumn of table.columns.added) {
      debug(`Creating column ${addedColumn.name} on ${table.name}`);

      if (addedColumn.type === 'increments' && !db.dialect.canAddIncrements()) {
        await trx.execute(
          ddl.addColumn(db, table.name, { ...addedColumn, type: 'integer', unsigned: true })
        );
        await ddl.runAll(
          trx,
          ddl.createIndex(db, table.name, {
            type: 'primary',
            name: `${table.name}_pkey`,
            columns: [addedColumn.name],
          })
        );
      } else {
        await trx.execute(ddl.addColumn(db, table.name, addedColumn));
      }
    }

    // once the columns have all been updated, we can create indexes again
    for (const updatedForeignKey of table.foreignKeys.updated) {
      debug(`Recreating updated foreign key ${updatedForeignKey.name} on ${table.name}`);
      await trx.execute(ddl.addForeignKey(db, table.name, updatedForeignKey.object));
    }

    for (const updatedIndex of table.indexes.updated) {
      debug(`Recreating updated index ${updatedIndex.name} on ${table.name}`);
      await ddl.runAll(trx, ddl.createIndex(db, table.name, updatedIndex.object));
    }

    for (const addedForeignKey of table.foreignKeys.added) {
      debug(`Creating foreign key ${addedForeignKey.name} on ${table.name}`);
      await trx.execute(ddl.addForeignKey(db, table.name, addedForeignKey));
    }

    for (const addedIndex of table.indexes.added) {
      debug(`Creating index ${addedIndex.name} on ${table.name}`);
      await ddl.runAll(trx, ddl.createIndex(db, table.name, addedIndex));
    }
  };

  /**
   * Get the current column type from the database
   */
  const getCurrentColumnType = async (
    tableName: string,
    columnName: string
  ): Promise<string | null> => {
    try {
      const schemaName = db.getSchemaName();
      const { rows } = await db.connection.execute<{ data_type: string }>(
        sql`SELECT data_type FROM information_schema.columns WHERE table_name = ${tableName} AND column_name = ${columnName} ${
          schemaName ? sql`AND table_schema = ${schemaName}` : sql``
        } LIMIT 1`
      );

      return rows[0]?.data_type || null;
    } catch (error) {
      // Log error but don't fail the migration
      debug(
        `Failed to get column type for ${tableName}.${columnName}: ${error instanceof Error ? error.message : String(error)}`
      );
      return null;
    }
  };

  /**
   * Apply column properties after type conversion
   */
  const applyColumnProperties = async (
    trx: Executor,
    tableName: string,
    columnName: string,
    column: Column
  ) => {
    // Apply NOT NULL constraint
    if (column.notNullable) {
      await trx.execute(
        raw(`ALTER TABLE ?? ALTER COLUMN ?? SET NOT NULL`, [tableName, columnName])
      );
    } else {
      await trx.execute(
        raw(`ALTER TABLE ?? ALTER COLUMN ?? DROP NOT NULL`, [tableName, columnName])
      );
    }

    // Apply default value
    if (column.defaultTo !== undefined && column.defaultTo !== null) {
      const [defaultValue, defaultOpts] = castArray(column.defaultTo);
      if (defaultOpts?.isRaw) {
        await trx.execute(
          raw(`ALTER TABLE ?? ALTER COLUMN ?? SET DEFAULT ${defaultValue}`, [tableName, columnName])
        );
      } else {
        // PostgreSQL doesn't support parameterized SET DEFAULT, so we need to escape the value
        const escapedDefault =
          typeof defaultValue === 'string' ? `'${defaultValue.replace(/'/g, "''")}'` : defaultValue;
        await trx.execute(
          raw(`ALTER TABLE ?? ALTER COLUMN ?? SET DEFAULT ${escapedDefault}`, [
            tableName,
            columnName,
          ])
        );
      }
    }
  };

  /**
   * Handle special type conversions that require custom SQL
   */
  const handleSpecialTypeConversions = async (
    trx: Executor,
    table: TableDiff['diff'],
    preloadedColumnTypes: Record<string, string | null> = {}
  ) => {
    // Only PostgreSQL needs special handling for now
    if (db.config.connection.client !== 'postgres') {
      return;
    }

    const conversionsToApply = [];

    // Check each updated column for special type conversions
    for (const updatedColumn of table.columns.updated) {
      const { name: columnName, object: column } = updatedColumn;

      // Use pre-loaded column type if available, otherwise fetch it
      const currentType =
        preloadedColumnTypes[columnName] ?? (await getCurrentColumnType(table.name, columnName));

      if (currentType) {
        // Check if dialect has special conversion SQL
        const conversionSQL = db.dialect.getColumnTypeConversionSQL(currentType, column.type);

        if (conversionSQL) {
          conversionsToApply.push({
            column: updatedColumn,
            sql: conversionSQL.sql,
            params: [table.name, columnName, columnName],
            currentType,
            targetType: column.type,
            warning: conversionSQL.warning,
          });
        }
      }
    }

    // Apply conversions
    for (const conversion of conversionsToApply) {
      const { column, sql, params, currentType, targetType, warning } = conversion;

      // Log warning about type conversion
      const warningMessage = warning || 'This conversion may result in data changes.';
      db.logger.warn(
        `Database type conversion: "${table.name}.${column.name}" from "${currentType}" to "${targetType}". ${warningMessage}`
      );

      debug(`Applying special type conversion for column ${column.name} on ${table.name}`);
      debug(`Executing SQL: ${sql} with params: ${JSON.stringify(params)}`);

      try {
        // Execute the conversion using the transaction connection
        await trx.execute(raw(sql, params));
        debug(`Successfully converted ${column.name} from ${currentType} to ${targetType}`);
      } catch (conversionError) {
        db.logger.error(
          `Failed to convert column ${column.name}: ${conversionError instanceof Error ? conversionError.message : String(conversionError)}`
        );
        throw conversionError;
      }

      // Apply other column properties
      await applyColumnProperties(trx, table.name, column.name, column.object);

      // Remove from standard updates to prevent double processing
      table.columns.updated = table.columns.updated.filter((col) => col.name !== column.name);
    }
  };

  return {
    createTable,
    alterTable,
    dropTable,
    createTableForeignKeys,
    dropTableForeignKeys,
    dropForeignKeyIfExists,
    handleSpecialTypeConversions,
    getCurrentColumnType,
  };
};
