import { sql } from 'drizzle-orm';

import type { Executor } from '../../connection';

import Dialect from '../dialect';
import MysqlSchemaInspector from './schema-inspector';
import MysqlDatabaseInspector from './database-inspector';
import type { Database } from '../..';

import type { Information } from './database-inspector';

export default class MysqlDialect extends Dialect {
  schemaInspector: MysqlSchemaInspector;

  databaseInspector: MysqlDatabaseInspector;

  info: Information | null = null;

  constructor(db: Database) {
    super(db, 'mysql');

    this.schemaInspector = new MysqlSchemaInspector(db);
    this.databaseInspector = new MysqlDatabaseInspector(db);
  }

  configure(connection: Record<string, any>) {
    connection.supportBigNumbers = true;
    // Only allow bigNumberStrings option set to be true if no connection option passed
    // Otherwise bigNumberStrings option should be allowed to used from DB config
    if (connection.bigNumberStrings === undefined) {
      connection.bigNumberStrings = true;
    }
    connection.typeCast = (
      field: { type: string; string: () => string; length: number },
      next: () => void
    ) => {
      if (field.type === 'DECIMAL' || field.type === 'NEWDECIMAL') {
        const value = field.string();
        return value === null ? null : Number(value);
      }

      if (field.type === 'TINY' && field.length === 1) {
        const value = field.string();
        return value ? value === '1' : null;
      }

      if (field.type === 'DATE') {
        return field.string();
      }

      return next();
    };
  }

  async initialize(_native: unknown, run: (sql: string) => Promise<unknown>) {
    try {
      await run(`set session sql_require_primary_key = 0;`);
    } catch {
      // Ignore error due to lack of session permissions
    }

    // We only need to get info on the first connection in the pool
    if (!this.info) {
      this.info = await this.databaseInspector.getInformation(run);
    }
  }

  async startSchemaUpdate() {
    try {
      await this.db.connection.execute(`set foreign_key_checks = 0;`);
      await this.db.connection.execute(`set session sql_require_primary_key = 0;`);
    } catch {
      // Ignore error due to lack of session permissions
    }
  }

  async endSchemaUpdate() {
    await this.db.connection.execute(`set foreign_key_checks = 1;`);
  }

  getSqlType(type: string) {
    // vectors are stored as a JSON array of numbers
    return type === 'vector' ? 'jsonb' : type;
  }

  supportsUnsigned() {
    return true;
  }

  usesForeignKeys() {
    return true;
  }

  /**
   * Drops the foreign-key constraint named `name` on `table` (MySQL FK names
   * are unique per database, so a stale one blocks re-creating it on any
   * table), then the index of the same name. Runs on `trx`.
   */
  async dropSchemaObject(
    trx: Executor,
    { table, name }: { table: string; name: string }
  ): Promise<boolean> {
    let dropped = false;

    const { rows: foreignKeys } = await trx.execute(
      sql`SELECT 1
       FROM information_schema.table_constraints
       WHERE table_schema = database() AND table_name = ${table} AND constraint_name = ${name}
       AND constraint_type = 'FOREIGN KEY'
       LIMIT 1`
    );
    if (foreignKeys.length > 0) {
      await trx.execute(
        sql`ALTER TABLE ${sql.identifier(table)} DROP FOREIGN KEY ${sql.identifier(name)}`
      );
      dropped = true;
    }

    const { rows: indexes } = await trx.execute(
      sql`SELECT 1
       FROM information_schema.statistics
       WHERE table_schema = database() AND table_name = ${table} AND index_name = ${name}
       LIMIT 1`
    );
    if (indexes.length > 0) {
      await trx.execute(
        sql`ALTER TABLE ${sql.identifier(table)} DROP INDEX ${sql.identifier(name)}`
      );
      dropped = true;
    }

    return dropped;
  }

  transformErrors(error: Error) {
    super.transformErrors(error);
  }
}
