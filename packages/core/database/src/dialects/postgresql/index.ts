import type { Knex } from 'knex';

import * as errors from '../../errors';
import type { Database } from '../..';
import Dialect from '../dialect';
import {
  DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS,
  DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS,
  getPostgresAdvisoryLockKeys,
  runWithPinnedConnectionLock,
  sleep,
  type MigrationLockOptions,
} from '../migration-lock';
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

  async initialize(nativeConnection: unknown) {
    // Don't cast DATE string to Date()
    this.db.connection.client.driver.types.setTypeParser(
      this.db.connection.client.driver.types.builtins.DATE,
      'text',
      (v: unknown) => v
    );
    // Don't parse JSONB automatically
    this.db.connection.client.driver.types.setTypeParser(
      this.db.connection.client.driver.types.builtins.JSONB,
      'text',
      (v: unknown) => v
    );
    this.db.connection.client.driver.types.setTypeParser(
      this.db.connection.client.driver.types.builtins.NUMERIC,
      'text',
      parseFloat
    );

    // If we're using a schema, set the default path for all table names in queries to use that schema
    // Ideally we would rely on Knex config.searchPath to do this for us
    // However, createConnection must remain synchronous and if the user is using a connection function,
    // we do not know what their schema is until after the connection is resolved
    const schemaName = this.db.getSchemaName();
    if (schemaName) {
      await this.db.connection
        .raw(`SET search_path TO "${schemaName}"`)
        .connection(nativeConnection);
    }
  }

  usesForeignKeys() {
    return true;
  }

  async withMigrationLock<T>(
    lockName: string,
    fn: () => Promise<T>,
    options?: MigrationLockOptions
  ): Promise<T> {
    const rawTimeoutSeconds = options?.timeoutSeconds ?? DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS;
    const timeoutSeconds =
      typeof rawTimeoutSeconds === 'number' && Number.isFinite(rawTimeoutSeconds)
        ? Math.max(0, rawTimeoutSeconds)
        : DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS;
    const rawPollIntervalMs = options?.pollIntervalMs ?? DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS;
    const pollIntervalMs =
      typeof rawPollIntervalMs === 'number' && Number.isFinite(rawPollIntervalMs)
        ? Math.max(0, Math.floor(rawPollIntervalMs))
        : DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS;
    const schema = this.db.getSchemaName?.() || 'public';
    const [key1, key2] = getPostgresAdvisoryLockKeys(`strapi:${schema}:${lockName}`);

    if (
      !Number.isSafeInteger(key1) ||
      !Number.isSafeInteger(key2) ||
      key1 < -2147483648 ||
      key1 > 2147483647 ||
      key2 < -2147483648 ||
      key2 > 2147483647
    ) {
      throw new Error(`Invalid PostgreSQL advisory lock keys for "${lockName}"`);
    }

    // Inline the validated 32-bit integer keys (no `?` parameter bindings) so
    // pg uses the simple query protocol and does not hold a snapshot/portal
    // that would block CREATE INDEX CONCURRENTLY in user migrations.
    const tryLockSql = `SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired`;

    return runWithPinnedConnectionLock(
      this.db,
      {
        lockName,
        acquire: async (conn) => {
          await this.db.connection.raw('BEGIN').connection(conn);

          try {
            await this.db.connection
              .raw("SET LOCAL idle_in_transaction_session_timeout = '0'")
              .connection(conn);
            await this.db.connection.raw('SET LOCAL tcp_keepalives_idle = 60').connection(conn);
            await this.db.connection.raw('SET LOCAL tcp_keepalives_interval = 10').connection(conn);
            await this.db.connection.raw('SET LOCAL tcp_keepalives_count = 6').connection(conn);

            const deadline = timeoutSeconds <= 0 ? 0 : Date.now() + timeoutSeconds * 1000;
            let lockAcquired = false;

            while (!lockAcquired) {
              const tryResult = await this.db.connection.raw(tryLockSql).connection(conn);
              const acquired = tryResult?.rows?.[0]?.acquired;

              if (acquired === true || acquired === 't' || acquired === 1) {
                lockAcquired = true;
                break;
              }

              const remainingMs = deadline - Date.now();
              if (timeoutSeconds <= 0 || remainingMs <= 0) {
                throw new Error(
                  `Timed out after ${timeoutSeconds}s waiting for PostgreSQL migration lock "${lockName}"`
                );
              }

              await sleep(Math.min(pollIntervalMs, remainingMs));
            }
          } catch (acquireErr) {
            try {
              await this.db.connection.raw('ROLLBACK').connection(conn);
            } catch {
              // Preserve the original acquire error; runWithPinnedConnectionLock will dispose the connection.
            }
            throw acquireErr;
          }
        },
        release: async (conn) => {
          await this.db.connection.raw('COMMIT').connection(conn);
        },
      },
      fn
    );
  }

  canRenameSchemaObjects() {
    return true;
  }

  async renameSchemaObject(
    trx: Knex,
    { table, from, to }: { table: string; from: string; to: string }
  ): Promise<boolean> {
    const hasConstraint = async (name: string): Promise<boolean> => {
      const result = await trx.raw(
        `SELECT 1
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = current_schema() AND t.relname = ? AND c.conname = ?
         LIMIT 1`,
        [table, name]
      );
      return result.rows.length > 0;
    };

    const hasIndex = async (name: string): Promise<boolean> => {
      const result = await trx.raw(
        `SELECT 1
         FROM pg_indexes
         WHERE schemaname = current_schema() AND tablename = ? AND indexname = ?
         LIMIT 1`,
        [table, name]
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
        await trx.raw('ALTER TABLE ?? RENAME CONSTRAINT ?? TO ??', [table, from, to]);
        renamed = true;
      }
    }

    if ((await hasIndex(from)) && !(await hasIndex(to))) {
      await trx.raw('ALTER INDEX ?? RENAME TO ??', [from, to]);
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
