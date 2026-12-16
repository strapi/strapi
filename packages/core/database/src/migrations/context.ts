import type { Knex } from 'knex';

import type { Database } from '..';
import type {
  MigrationColumnDefinition,
  MigrationContext,
  MigrationDataClient,
  MigrationDialect,
  MigrationForeignKeyDefinition,
  MigrationIndexOptions,
  MigrationRawDefault,
  MigrationSchemaClient,
  MigrationTableBuilder,
} from './define-migration';

const isRawDefault = (value: unknown): value is MigrationRawDefault => {
  return (
    typeof value === 'object' &&
    value !== null &&
    'raw' in value &&
    typeof (value as MigrationRawDefault).raw === 'string' &&
    Object.keys(value).length === 1
  );
};

const resolveDialect = (db: Database): MigrationDialect => {
  const client = db.dialect?.client;

  if (client === 'postgres' || client === 'mysql' || client === 'sqlite') {
    return client;
  }

  return 'sqlite';
};

const applyColumnDefinition = (
  trx: Knex.Transaction,
  tableBuilder: Knex.TableBuilder,
  columnName: string,
  definition: MigrationColumnDefinition
): Knex.ColumnBuilder => {
  const { type, args = [], nullable, defaultTo, unsigned, primary, unique } = definition;

  const columnMethod = tableBuilder[type as keyof Knex.TableBuilder] as unknown as (
    name: string,
    ...rest: unknown[]
  ) => Knex.ColumnBuilder;

  if (typeof columnMethod !== 'function') {
    throw new Error(`Unsupported migration column type "${type}" for column "${columnName}"`);
  }

  const col = columnMethod.call(tableBuilder, columnName, ...args);

  if (unsigned === true) {
    col.unsigned();
  }

  if (defaultTo !== undefined) {
    if (isRawDefault(defaultTo)) {
      col.defaultTo(trx.raw(defaultTo.raw));
    } else {
      col.defaultTo(defaultTo as Knex.Value);
    }
  }

  if (nullable === false) {
    col.notNullable();
  } else if (nullable === true) {
    col.nullable();
  }

  if (primary === true) {
    col.primary();
  }

  if (unique === true) {
    col.unique();
  }

  return col;
};

const applyForeignKey = (
  db: Database,
  tableBuilder: Knex.TableBuilder,
  definition: MigrationForeignKeyDefinition
) => {
  const schemaName = db.getSchemaName?.();
  const targetTable = schemaName
    ? `${schemaName}.${definition.referencedTable}`
    : definition.referencedTable;

  const constraint = tableBuilder
    .foreign(definition.columns, definition.name)
    .references(definition.referencedColumns)
    .inTable(targetTable);

  if (definition.onDelete) {
    constraint.onDelete(definition.onDelete);
  }

  if (definition.onUpdate) {
    constraint.onUpdate(definition.onUpdate);
  }
};

const createTableBuilderAdapter = (
  db: Database,
  trx: Knex.Transaction,
  tableBuilder: Knex.TableBuilder
): MigrationTableBuilder => {
  const adapter: MigrationTableBuilder = {
    increments(name = 'id') {
      tableBuilder.increments(name);
      return adapter;
    },
    column(name, definition) {
      applyColumnDefinition(trx, tableBuilder, name, definition);
      return adapter;
    },
    timestamps() {
      tableBuilder.datetime('created_at', { useTz: false }).nullable();
      tableBuilder.datetime('updated_at', { useTz: false }).nullable();
      return adapter;
    },
    primary(columns, options) {
      tableBuilder.primary(columns, options?.name ? { constraintName: options.name } : undefined);
      return adapter;
    },
    index(columns, options) {
      tableBuilder.index(columns, options?.name);
      return adapter;
    },
    unique(columns, options) {
      tableBuilder.unique(columns, options?.name ? { indexName: options.name } : undefined);
      return adapter;
    },
    foreignKey(definition) {
      applyForeignKey(db, tableBuilder, definition);
      return adapter;
    },
  };

  return adapter;
};

export const createMigrationContext = (db: Database, trx: Knex.Transaction): MigrationContext => {
  const schemaOf = () => db.getSchemaConnection(trx);
  const tableOf = (tableName: string) => {
    const schemaName = db.getSchemaName?.();
    return schemaName ? trx(tableName).withSchema(schemaName) : trx(tableName);
  };

  const schema: MigrationSchemaClient = {
    async hasTable(tableName) {
      return schemaOf().hasTable(tableName);
    },

    async hasColumn(tableName, columnName) {
      return schemaOf().hasColumn(tableName, columnName);
    },

    async createTable(tableName, build) {
      await schemaOf().createTable(tableName, (tableBuilder) => {
        const adapter = createTableBuilderAdapter(db, trx, tableBuilder);
        build(adapter);
      });
    },

    async dropTable(tableName, options = {}) {
      if (options.ifExists !== false) {
        await schemaOf().dropTableIfExists(tableName);
      } else {
        await schemaOf().dropTable(tableName);
      }
    },

    async renameTable(from, to, options) {
      if (typeof db.schema?.renameTable === 'function') {
        return db.schema.renameTable(trx, { from, to, comment: options?.comment });
      }

      if (!(await schemaOf().hasTable(from)) || (await schemaOf().hasTable(to))) {
        return false;
      }

      await schemaOf().renameTable(from, to);
      return true;
    },

    async addColumn(tableName, columnName, definition) {
      await schemaOf().alterTable(tableName, (tableBuilder) => {
        applyColumnDefinition(trx, tableBuilder, columnName, definition);
      });
    },

    async alterColumn(tableName, columnName, definition) {
      await schemaOf().alterTable(tableName, (tableBuilder) => {
        applyColumnDefinition(trx, tableBuilder, columnName, definition).alter();
      });
    },

    async dropColumn(tableName, columnName) {
      await schemaOf().alterTable(tableName, (tableBuilder) => {
        tableBuilder.dropColumn(columnName);
      });
    },

    async renameColumn(tableName, from, to, options) {
      if (typeof db.schema?.renameColumn === 'function') {
        return db.schema.renameColumn(trx, {
          table: tableName,
          from,
          to,
          comment: options?.comment,
        });
      }

      if (
        !(await schemaOf().hasTable(tableName)) ||
        !(await schemaOf().hasColumn(tableName, from)) ||
        (await schemaOf().hasColumn(tableName, to))
      ) {
        return false;
      }

      await schemaOf().alterTable(tableName, (tableBuilder) => {
        tableBuilder.renameColumn(from, to);
      });
      return true;
    },

    async addIndex(tableName, columns, options: MigrationIndexOptions = {}) {
      await schemaOf().alterTable(tableName, (tableBuilder) => {
        if (options.unique) {
          tableBuilder.unique(columns, options.name ? { indexName: options.name } : undefined);
        } else {
          tableBuilder.index(columns, options.name);
        }
      });
    },

    async dropIndex(tableName, columns, options: MigrationIndexOptions = {}) {
      await schemaOf().alterTable(tableName, (tableBuilder) => {
        if (options.unique) {
          tableBuilder.dropUnique(columns, options.name);
        } else {
          tableBuilder.dropIndex(columns, options.name);
        }
      });
    },

    async addForeignKey(tableName, definition) {
      await schemaOf().alterTable(tableName, (tableBuilder) => {
        applyForeignKey(db, tableBuilder, definition);
      });
    },

    async dropForeignKey(tableName, columns, options) {
      await schemaOf().alterTable(tableName, (tableBuilder) => {
        tableBuilder.dropForeign(columns, options?.name);
      });
    },
  };

  const data: MigrationDataClient = {
    async selectRows(tableName, options = {}) {
      let query = tableOf(tableName).select(options.columns ?? '*');

      if (options.where) {
        query = query.where(options.where);
      }

      if (options.limit !== undefined) {
        query = query.limit(options.limit);
      }

      if (options.offset !== undefined) {
        query = query.offset(options.offset);
      }

      return query;
    },

    async insertRows(tableName, rows) {
      const batch = Array.isArray(rows) ? rows : [rows];
      if (batch.length === 0) {
        return;
      }
      await tableOf(tableName).insert(batch);
    },

    async updateRows(tableName, options) {
      return tableOf(tableName).where(options.where).update(options.set);
    },

    async renameRows(tableName, options) {
      if (typeof db.schema?.updateRows === 'function') {
        return db.schema.updateRows(trx, {
          table: tableName,
          where: options.where,
          set: options.set,
          guardColumn: options.guardColumn,
          comment: options.comment,
        });
      }

      const updated = await tableOf(tableName).where(options.where).update(options.set);
      return updated > 0;
    },

    async deleteRows(tableName, where) {
      return tableOf(tableName).where(where).del();
    },

    async applyAttributeRenames(renames, options) {
      if (typeof db.schema?.applyAttributeRenames === 'function') {
        return db.schema.applyAttributeRenames(trx, { renames, comment: options?.comment });
      }

      return false;
    },
  };

  return {
    dialect: resolveDialect(db),
    schema,
    data,
    logger: db.logger,
    async raw(sql, bindings = []) {
      return trx.raw(sql, bindings as Knex.RawBinding[]);
    },
  };
};
