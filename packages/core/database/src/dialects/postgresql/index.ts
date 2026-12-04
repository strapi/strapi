import { sql } from 'drizzle-orm';

import type { Executor } from '../../connection';

import * as errors from '../../errors';
import type { Database } from '../..';
import Dialect from '../dialect';
import PostgresqlSchemaInspector from './schema-inspector';

export default class PostgresDialect extends Dialect {
  schemaInspector: PostgresqlSchemaInspector;

  constructor(db: Database) {
    super(db, 'postgres');

    this.schemaInspector = new PostgresqlSchemaInspector(db);
  }

  useReturning() {
    return true;
  }

  configure() {
    // `pg` parses type ids process-wide, as knex's pg client did
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { types } = require('pg');
    // Don't cast DATE string to Date()
    types.setTypeParser(types.builtins.DATE, 'text', (v: unknown) => v);
    // Don't parse JSONB automatically
    types.setTypeParser(types.builtins.JSONB, 'text', (v: unknown) => v);
    types.setTypeParser(types.builtins.NUMERIC, 'text', parseFloat);
  }

  async initialize(_native: unknown, run: (sql: string) => Promise<unknown>) {
    // If we're using a schema, set the default path for all table names in queries to use that schema
    const schemaName = this.db.getSchemaName();
    if (schemaName) {
      await run(`SET search_path TO "${schemaName.replace(/"/g, '""')}"`);
    }
  }

  /** pgvector: `vector(n)` columns and the `<=>`, `<->`, `<#>` distance operators. */
  supportsVectors() {
    return true;
  }

  usesForeignKeys() {
    return true;
  }

  canRenameSchemaObjects() {
    return true;
  }

  async renameSchemaObject(
    trx: Executor,
    { table, from, to }: { table: string; from: string; to: string }
  ): Promise<boolean> {
    const hasConstraint = async (name: string): Promise<boolean> => {
      const result = await trx.execute(
        sql`SELECT 1
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = current_schema() AND t.relname = ${table} AND c.conname = ${name}
         LIMIT 1`
      );
      return result.rows.length > 0;
    };

    const hasIndex = async (name: string): Promise<boolean> => {
      const result = await trx.execute(
        sql`SELECT 1
         FROM pg_indexes
         WHERE schemaname = current_schema() AND tablename = ${table} AND indexname = ${name}
         LIMIT 1`
      );
      return result.rows.length > 0;
    };

    let renamed = false;

    // Unique constraints back their index with the same name, so renaming the
    // constraint renames that index too. Foreign-key constraints do not: Strapi
    // also creates a separate, same-named index on the FK column, which is
    // renamed in the second step below.
    if (await hasConstraint(from)) {
      if (!(await hasConstraint(to)) && !(await hasIndex(to))) {
        await trx.execute(
          sql`ALTER TABLE ${sql.identifier(table)} RENAME CONSTRAINT ${sql.identifier(from)} TO ${sql.identifier(to)}`
        );
        renamed = true;
      }
    }

    if ((await hasIndex(from)) && !(await hasIndex(to))) {
      await trx.execute(sql`ALTER INDEX ${sql.identifier(from)} RENAME TO ${sql.identifier(to)}`);
      renamed = true;
    }

    return renamed;
  }

  getSqlType(type: string) {
    switch (type) {
      case 'timestamp': {
        return 'datetime';
      }
      default: {
        return type;
      }
    }
  }

  transformErrors(error: NodeJS.ErrnoException) {
    switch (error.code) {
      case '23502': {
        throw new errors.NotNullError({
          column: 'column' in error ? `${error.column}` : undefined,
        });
      }
      default: {
        super.transformErrors(error);
      }
    }
  }

  /**
   * Get column type conversion SQL with USING clause for PostgreSQL
   * @param currentType - The current PostgreSQL data type
   * @param targetType - The target Strapi type
   * @returns SQL string with USING clause or null if no special conversion needed
   */
  getColumnTypeConversionSQL(
    currentType: string,
    targetType: string
  ): {
    sql: string;
    typeClause: string;
    warning?: string;
  } | null {
    // Time to datetime conversion
    if (targetType === 'datetime' && currentType === 'time without time zone') {
      return {
        sql: `ALTER TABLE ?? ALTER COLUMN ?? TYPE timestamp(6) USING ('1970-01-01 ' || ??::text)::timestamp`,
        typeClause: 'timestamp(6)',
        warning:
          'Time values will be converted to datetime with default date "1970-01-01". Original time values will be preserved.',
      };
    }

    // Datetime to time conversion
    if (targetType === 'time' && currentType === 'timestamp without time zone') {
      return {
        sql: `ALTER TABLE ?? ALTER COLUMN ?? TYPE time(3) USING ??::time`,
        typeClause: 'time(3)',
        warning: 'Datetime values will be converted to time only. Date information will be lost.',
      };
    }

    // No special conversion needed
    return null;
  }
}
