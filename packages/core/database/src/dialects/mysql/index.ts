import type { Knex } from 'knex';

import Dialect from '../dialect';
import {
  DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS,
  getMysqlLockName,
  parseMysqlLockResult,
  runWithPinnedConnectionLock,
  type MigrationLockOptions,
} from '../migration-lock';
import MysqlSchemaInspector from './schema-inspector';
import MysqlDatabaseInspector from './database-inspector';
import type { Database } from '../..';

import type { Information } from './database-inspector';

const isPxcStrictModeError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const err = error as { message?: unknown; sqlMessage?: unknown };
  const message = typeof err.message === 'string' ? err.message : '';
  const sqlMessage = typeof err.sqlMessage === 'string' ? err.sqlMessage : '';

  return /pxc_strict_mode/i.test(message) || /pxc_strict_mode/i.test(sqlMessage);
};

export default class MysqlDialect extends Dialect {
  schemaInspector: MysqlSchemaInspector;

  databaseInspector: MysqlDatabaseInspector;

  info: Information | null = null;

  constructor(db: Database) {
    super(db, 'mysql');

    this.schemaInspector = new MysqlSchemaInspector(db);
    this.databaseInspector = new MysqlDatabaseInspector(db);
  }

  configure(conn?: Knex.MySqlConnectionConfig) {
    const connection = conn || (this.db.config.connection.connection as Knex.MySqlConnectionConfig);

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

  async initialize(nativeConnection: unknown) {
    try {
      await this.db.connection
        .raw(`set session sql_require_primary_key = 0;`)
        .connection(nativeConnection);
    } catch {
      // Ignore error due to lack of session permissions
    }

    // We only need to get info on the first connection in the pool
    /**
     * Note: There is a race condition here where if two connections are opened at the same time, both will retrieve
     * db info, but it doesn't cause issues, it's just one wasted query one time, so we can safely leave it to avoid
     * adding extra complexity
     * */
    if (!this.info) {
      this.info = await this.databaseInspector.getInformation(nativeConnection);
    }
  }

  async startSchemaUpdate() {
    try {
      await this.db.connection.raw(`set foreign_key_checks = 0;`);
      await this.db.connection.raw(`set session sql_require_primary_key = 0;`);
    } catch {
      // Ignore error due to lack of session permissions
    }
  }

  async endSchemaUpdate() {
    await this.db.connection.raw(`set foreign_key_checks = 1;`);
  }

  supportsUnsigned() {
    return true;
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
        ? Math.max(0, Math.floor(rawTimeoutSeconds))
        : DEFAULT_MIGRATION_LOCK_TIMEOUT_SECONDS;
    const fallbackDatabase = this.db.connection.client?.connectionSettings?.database ?? '';
    let mysqlLockName = getMysqlLockName(fallbackDatabase, lockName);

    return runWithPinnedConnectionLock(
      this.db,
      {
        lockName,
        acquire: async (conn) => {
          const [dbRows] = (await this.db.connection
            .raw('SELECT DATABASE() AS db')
            .connection(conn)) ?? [[]];
          const activeDatabase =
            typeof dbRows?.[0]?.db === 'string' && dbRows[0].db.length > 0
              ? dbRows[0].db
              : fallbackDatabase;
          mysqlLockName = getMysqlLockName(activeDatabase, lockName);

          const deadline = timeoutSeconds <= 0 ? 0 : Date.now() + timeoutSeconds * 1000;
          let lockAcquired = false;

          while (!lockAcquired) {
            const sliceSeconds = timeoutSeconds <= 0 ? 0 : 1;
            let rows: Array<{ acquired?: unknown }> | undefined;

            try {
              [rows] = await this.db.connection
                .raw('SELECT GET_LOCK(?, ?) AS acquired', [mysqlLockName, sliceSeconds])
                .connection(conn);
            } catch (error) {
              if (isPxcStrictModeError(error)) {
                if (this.db.config?.settings?.allowUnlockedMigrations === false) {
                  throw new Error(
                    `MySQL server rejected GET_LOCK for "${lockName}" due to pxc_strict_mode, and settings.allowUnlockedMigrations is false.`,
                    { cause: error }
                  );
                }

                this.db.logger?.warn(
                  `MySQL server rejected GET_LOCK due to pxc_strict_mode; running migrations for "${lockName}" without a distributed lock. ` +
                    'Avoid starting multiple Percona XtraDB Cluster instances simultaneously during upgrades.'
                );
                return false;
              }
              throw error;
            }

            const rawValue = rows?.[0]?.acquired;
            const result = parseMysqlLockResult(rawValue);

            if (result === 1) {
              lockAcquired = true;
              break;
            }

            if (result === 0) {
              if (timeoutSeconds <= 0 || Date.now() >= deadline) {
                throw new Error(
                  `Timed out after ${timeoutSeconds}s waiting to acquire MySQL migration lock "${lockName}".`
                );
              }
              continue;
            }

            throw new Error(
              `Failed to acquire MySQL migration lock "${lockName}" (GET_LOCK returned ${String(rawValue)}).`
            );
          }

          return true;
        },
        release: async (conn) => {
          const [rows] = (await this.db.connection
            .raw('SELECT RELEASE_LOCK(?) AS released', [mysqlLockName])
            .connection(conn)) ?? [[]];
          const released = parseMysqlLockResult(rows?.[0]?.released);

          if (released !== 1) {
            throw new Error(
              `MySQL migration lock "${lockName}" was not held by this session during release`
            );
          }
        },
      },
      fn
    );
  }

  /**
   * Drops the foreign-key constraint named `name` on `table` (MySQL FK names
   * are unique per database, so a stale one blocks re-creating it on any
   * table), then the index of the same name. Runs on `trx`.
   */
  async dropSchemaObject(
    trx: Knex,
    { table, name }: { table: string; name: string }
  ): Promise<boolean> {
    let dropped = false;

    const [foreignKeys] = await trx.raw(
      `SELECT 1
       FROM information_schema.table_constraints
       WHERE table_schema = database() AND table_name = ? AND constraint_name = ?
       AND constraint_type = 'FOREIGN KEY'
       LIMIT 1`,
      [table, name]
    );
    if (foreignKeys.length > 0) {
      await trx.raw('ALTER TABLE ?? DROP FOREIGN KEY ??', [table, name]);
      dropped = true;
    }

    const [indexes] = await trx.raw(
      `SELECT 1
       FROM information_schema.statistics
       WHERE table_schema = database() AND table_name = ? AND index_name = ?
       LIMIT 1`,
      [table, name]
    );
    if (indexes.length > 0) {
      await trx.raw('ALTER TABLE ?? DROP INDEX ??', [table, name]);
      dropped = true;
    }

    return dropped;
  }

  transformErrors(error: Error) {
    super.transformErrors(error);
  }
}
