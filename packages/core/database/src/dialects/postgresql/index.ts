import type { Knex } from 'knex';

import * as errors from '../../errors';
import type { Database } from '../..';
import Dialect from '../dialect';
import {
  DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS,
  DEFAULT_MIGRATION_LOCK_WAIT_LOG_INTERVAL_MS,
  DEFAULT_POSTGRES_LOCK_KEEPALIVE_INTERVAL_MS,
  MigrationLockConnectionLostError,
  MigrationLockTimeoutError,
  MigrationLockUnsupportedError,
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

  /**
   * Applies session settings that protect the lock transaction on long migrations.
   * They are optional: a server or proxy that rejects one of them must not abort the
   * transaction (which would drop the advisory lock), so they run inside a savepoint
   * and are skipped with a warning on failure.
   */
  private async applyOptionalLockSettings(conn: unknown): Promise<void> {
    const savepoint = 'strapi_migration_lock_settings';
    const settings = [
      "SET LOCAL idle_in_transaction_session_timeout = '0'",
      "SELECT set_config('transaction_timeout', '0', true) WHERE current_setting('transaction_timeout', true) IS NOT NULL",
      'SET LOCAL tcp_keepalives_idle = 60',
      'SET LOCAL tcp_keepalives_interval = 10',
      'SET LOCAL tcp_keepalives_count = 6',
    ];

    for (const sql of settings) {
      await this.db.connection.raw(`SAVEPOINT ${savepoint}`).connection(conn);

      try {
        await this.db.connection.raw(sql).connection(conn);
        await this.db.connection.raw(`RELEASE SAVEPOINT ${savepoint}`).connection(conn);
      } catch (error) {
        try {
          await this.db.connection.raw(`ROLLBACK TO SAVEPOINT ${savepoint}`).connection(conn);
          await this.db.connection.raw(`RELEASE SAVEPOINT ${savepoint}`).connection(conn);
        } catch {
          // If rolling back the savepoint fails, the connection itself is broken;
          // preserve the original error instead of logging a misleading GUC warning.
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        this.db.logger?.warn(
          `Could not apply optional PostgreSQL migration lock settings (${message}); continuing with server defaults.`
        );
      }
    }
  }

  async withMigrationLock<T>(
    lockName: string,
    fn: () => Promise<T>,
    options?: MigrationLockOptions
  ): Promise<T> {
    const rawTimeoutSeconds = options?.timeoutSeconds;
    const timeoutSeconds =
      typeof rawTimeoutSeconds === 'number' && Number.isFinite(rawTimeoutSeconds)
        ? Math.max(0, rawTimeoutSeconds)
        : undefined;
    const rawPollIntervalMs = options?.pollIntervalMs ?? DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS;
    const pollIntervalMs =
      typeof rawPollIntervalMs === 'number' && Number.isFinite(rawPollIntervalMs)
        ? Math.max(0, Math.floor(rawPollIntervalMs))
        : DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS;
    const rawWaitLogIntervalMs =
      options?.waitLogIntervalMs ?? DEFAULT_MIGRATION_LOCK_WAIT_LOG_INTERVAL_MS;
    const waitLogIntervalMs =
      typeof rawWaitLogIntervalMs === 'number' && Number.isFinite(rawWaitLogIntervalMs)
        ? Math.max(0, Math.floor(rawWaitLogIntervalMs))
        : DEFAULT_MIGRATION_LOCK_WAIT_LOG_INTERVAL_MS;
    const rawKeepAliveIntervalMs =
      options?.keepAliveIntervalMs ?? DEFAULT_POSTGRES_LOCK_KEEPALIVE_INTERVAL_MS;
    const keepAliveIntervalMs =
      typeof rawKeepAliveIntervalMs === 'number' && Number.isFinite(rawKeepAliveIntervalMs)
        ? Math.max(0, Math.floor(rawKeepAliveIntervalMs))
        : DEFAULT_POSTGRES_LOCK_KEEPALIVE_INTERVAL_MS;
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
    const tryLockSql = `SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired, pg_is_in_recovery() AS standby`;

    // The wait belongs to the whole acquisition, not to one connection: a reconnect
    // keeps the same deadline and log cadence.
    const waitStartedAt = Date.now();
    let waitDeadline = Number.POSITIVE_INFINITY;
    if (timeoutSeconds !== undefined) {
      waitDeadline = timeoutSeconds <= 0 ? 0 : waitStartedAt + timeoutSeconds * 1000;
    }
    let nextLogAt =
      waitLogIntervalMs > 0 ? waitStartedAt + waitLogIntervalMs : Number.POSITIVE_INFINITY;
    // Once another instance has been seen holding the lock, a connection error means the
    // connection was lost while waiting, not that advisory locks are unsupported.
    let sawWaiting = false;

    return runWithPinnedConnectionLock(
      this.db,
      {
        lockName,
        reconnectDelayMs: options?.reconnectDelayMs,
        deadlineMs: timeoutSeconds !== undefined ? waitDeadline : undefined,
        createTimeoutError:
          timeoutSeconds !== undefined
            ? () =>
                new MigrationLockTimeoutError(
                  `Timed out after ${timeoutSeconds}s waiting for PostgreSQL migration lock "${lockName}"`
                )
            : undefined,
        acquire: async (conn, hooks) => {
          let inTransaction = false;

          try {
            let lockAcquired = false;

            while (!lockAcquired) {
              // Open a fresh READ COMMITTED transaction per poll attempt and ROLLBACK
              // immediately when the lock is held, so waiting instances do not keep an
              // open transaction (which can block CREATE INDEX CONCURRENTLY or pin a
              // PgBouncer transaction-mode server connection).
              await this.db.connection.raw('BEGIN ISOLATION LEVEL READ COMMITTED').connection(conn);
              inTransaction = true;

              const tryResult = await this.db.connection.raw(tryLockSql).connection(conn);
              const row = tryResult?.rows?.[0];
              const acquired = row?.acquired;
              const standby = row?.standby;

              if (standby === true || standby === 't') {
                throw new MigrationLockUnsupportedError(
                  `PostgreSQL server is in recovery (standby); refusing to treat advisory lock "${lockName}" as a distributed lock`
                );
              }

              if (acquired === true) {
                await this.applyOptionalLockSettings(conn);
                lockAcquired = true;
                break;
              }

              // Anything other than an explicit `false` (NULL, a string, a missing row)
              // is unexpected. Throw so the fail-open path handles it instead of
              // silently treating it as "held by someone else" and polling forever.
              if (acquired !== false) {
                throw new MigrationLockUnsupportedError(
                  `Unexpected result from pg_try_advisory_xact_lock for "${lockName}": ${String(
                    acquired
                  )}`
                );
              }

              // Set before the ROLLBACK so a failure of that ROLLBACK counts as a lost
              // connection while waiting, not as a lock that was never seen held.
              sawWaiting = true;
              await this.db.connection.raw('ROLLBACK').connection(conn);
              inTransaction = false;
              hooks.onWaiting();

              const now = Date.now();
              if (timeoutSeconds !== undefined && (timeoutSeconds <= 0 || now >= waitDeadline)) {
                throw new MigrationLockTimeoutError(
                  `Timed out after ${timeoutSeconds}s waiting for PostgreSQL migration lock "${lockName}"`
                );
              }

              if (now >= nextLogAt) {
                const waitedSeconds = Math.floor((now - waitStartedAt) / 1000);
                this.db.logger?.info(
                  `Waiting for PostgreSQL migration lock "${lockName}" (${waitedSeconds}s elapsed)...`
                );
                nextLogAt = now + waitLogIntervalMs;
              }

              const sleepMs =
                timeoutSeconds === undefined
                  ? pollIntervalMs
                  : Math.min(pollIntervalMs, Math.max(0, waitDeadline - now));
              await sleep(sleepMs);
            }
          } catch (error) {
            if (inTransaction) {
              try {
                await this.db.connection.raw('ROLLBACK').connection(conn);
              } catch {
                // Preserve the original acquire error; runWithPinnedConnectionLock will dispose the connection.
              }
            }

            if (sawWaiting && !(error instanceof MigrationLockTimeoutError)) {
              throw new MigrationLockConnectionLostError(lockName, error);
            }
            throw error;
          }
        },
        keepAlive: {
          intervalMs: keepAliveIntervalMs,
          timeoutMs: 110_000,
          ping: async (conn) => {
            // Use SHOW (not SELECT 1) so the keepalive never takes a snapshot that
            // could block CREATE INDEX CONCURRENTLY in user migrations.
            await this.db.connection.raw('SHOW transaction_isolation').connection(conn);
          },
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
