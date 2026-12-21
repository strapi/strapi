import type { Knex } from 'knex';

import Dialect from '../dialect';
import {
  DEFAULT_MIGRATION_LOCK_POLL_INTERVAL_MS,
  DEFAULT_MIGRATION_LOCK_WAIT_LOG_INTERVAL_MS,
  DEFAULT_MYSQL_LOCK_KEEPALIVE_INTERVAL_MS,
  DEFAULT_MYSQL_LOCK_WAIT_TIMEOUT_SECONDS,
  MigrationLockConnectionLostError,
  MigrationLockTimeoutError,
  MigrationLockUnsupportedError,
  getMysqlLockName,
  parseMysqlLockResult,
  runWithPinnedConnectionLock,
  sleep,
  type MigrationLockOptions,
} from '../migration-lock';
import MysqlSchemaInspector from './schema-inspector';
import MysqlDatabaseInspector from './database-inspector';
import type { Database } from '../..';

import type { Information } from './database-inspector';

const isMysqlReadOnly = (value: unknown): boolean =>
  parseMysqlLockResult(value) === 1 || (typeof value === 'string' && value.toUpperCase() === 'ON');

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
      options?.keepAliveIntervalMs ?? DEFAULT_MYSQL_LOCK_KEEPALIVE_INTERVAL_MS;
    const keepAliveIntervalMs =
      typeof rawKeepAliveIntervalMs === 'number' && Number.isFinite(rawKeepAliveIntervalMs)
        ? Math.min(
            Math.max(1, Math.floor(rawKeepAliveIntervalMs)),
            Math.floor((DEFAULT_MYSQL_LOCK_WAIT_TIMEOUT_SECONDS * 1000) / 3)
          )
        : DEFAULT_MYSQL_LOCK_KEEPALIVE_INTERVAL_MS;
    const fallbackDatabase = this.db.connection.client?.connectionSettings?.database ?? '';
    let mysqlLockName = getMysqlLockName(fallbackDatabase, lockName);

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
    // connection was lost while waiting, not that GET_LOCK is unsupported.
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
                  `Timed out after ${timeoutSeconds}s waiting to acquire MySQL migration lock "${lockName}".`
                )
            : undefined,
        acquire: async (conn, hooks) => {
          try {
            const [dbRows] = (await this.db.connection
              .raw('SELECT DATABASE() AS db')
              .connection(conn)) ?? [[]];
            const activeDatabase =
              typeof dbRows?.[0]?.db === 'string' && dbRows[0].db.length > 0
                ? dbRows[0].db
                : fallbackDatabase;
            mysqlLockName = getMysqlLockName(activeDatabase, lockName);

            // Galera / PXC clusters do not replicate GET_LOCK across nodes: even when the
            // server accepts GET_LOCK instead of rejecting it (for example MariaDB Galera
            // or PXC with pxc_strict_mode != ENFORCING), the lock is only node-local.
            // Detect multi-node wsrep clusters so Strapi fails open honestly (or fails
            // closed when allowUnlocked is false) instead of silently overlapping.
            let galeraClusterSize = 0;
            try {
              const [wsrepRows] = (await this.db.connection
                .raw("SHOW STATUS LIKE 'wsrep_cluster_size'")
                .connection(conn)) as [Array<{ Value?: unknown }> | undefined];
              const rawClusterSize = wsrepRows?.[0]?.Value;
              const parsedClusterSize =
                typeof rawClusterSize === 'number'
                  ? rawClusterSize
                  : Number.parseInt(String(rawClusterSize ?? ''), 10);
              if (Number.isFinite(parsedClusterSize) && parsedClusterSize > 1) {
                galeraClusterSize = parsedClusterSize;
              }
            } catch {
              // Ignore permission errors or servers that do not expose wsrep status variables.
            }

            if (galeraClusterSize > 1) {
              throw new MigrationLockUnsupportedError(
                `MySQL GET_LOCK is not cluster-wide on multi-node Galera/PXC clusters (wsrep_cluster_size=${galeraClusterSize})`
              );
            }

            // MySQL Group Replication / InnoDB Cluster in multi-primary mode also keeps
            // GET_LOCK member-local (certification ignores named locks) and does not expose
            // wsrep status variables. Use SHOW VARIABLES LIKE (returns 0 rows cleanly when
            // GR is not installed, avoiding ER_UNKNOWN_SYSTEM_VARIABLE noise on standard
            // MySQL/MariaDB), and only query performance_schema when multi-primary is active.
            let grMultiPrimaryMembers = 0;
            try {
              const [grVarRows] = (await this.db.connection
                .raw("SHOW VARIABLES LIKE 'group_replication_single_primary_mode'")
                .connection(conn)) as [Array<{ Value?: unknown }> | undefined];
              const singlePrimary = grVarRows?.[0]?.Value;
              const isMultiPrimary =
                singlePrimary === 0 ||
                singlePrimary === '0' ||
                singlePrimary === false ||
                String(singlePrimary ?? '').toUpperCase() === 'OFF';
              if (isMultiPrimary) {
                const [grMemberRows] = (await this.db.connection
                  .raw(
                    "SELECT COUNT(*) AS online_members FROM performance_schema.replication_group_members WHERE MEMBER_STATE = 'ONLINE'"
                  )
                  .connection(conn)) as [Array<{ online_members?: unknown }> | undefined];
                const rawOnlineMembers = grMemberRows?.[0]?.online_members;
                const parsedOnlineMembers =
                  typeof rawOnlineMembers === 'number'
                    ? rawOnlineMembers
                    : Number.parseInt(String(rawOnlineMembers ?? ''), 10);
                if (Number.isFinite(parsedOnlineMembers) && parsedOnlineMembers > 1) {
                  grMultiPrimaryMembers = parsedOnlineMembers;
                }
              }
            } catch {
              // Ignore when Group Replication or performance_schema is unavailable.
            }

            if (grMultiPrimaryMembers > 1) {
              throw new MigrationLockUnsupportedError(
                `MySQL GET_LOCK is not cluster-wide on multi-primary Group Replication clusters (online_members=${grMultiPrimaryMembers})`
              );
            }

            // Set a bounded session wait_timeout (90s) so dead hosts without FIN/RST
            // release the lock promptly instead of waiting for the 8h default, while
            // servers with a very short wait_timeout (<30s) do not drop a healthy
            // holder between 30s keepalive pings (each ping resets the idle timer).
            try {
              await this.db.connection
                .raw(`SET SESSION wait_timeout = ${DEFAULT_MYSQL_LOCK_WAIT_TIMEOUT_SECONDS}`)
                .connection(conn);
            } catch {
              // Best effort: ignore when restricted by server permissions or proxy.
            }

            let lockAcquired = false;

            while (!lockAcquired) {
              const [rows] = (await this.db.connection
                .raw('SELECT GET_LOCK(?, 0) AS acquired, @@global.read_only AS read_only', [
                  mysqlLockName,
                ])
                .connection(conn)) as [
                Array<{ acquired?: unknown; read_only?: unknown }> | undefined,
              ];

              const rawValue = rows?.[0]?.acquired;
              const rawReadOnly = rows?.[0]?.read_only;
              const result = parseMysqlLockResult(rawValue);

              if (isMysqlReadOnly(rawReadOnly)) {
                if (result === 1) {
                  try {
                    await this.db.connection
                      .raw('SELECT RELEASE_LOCK(?) AS released', [mysqlLockName])
                      .connection(conn);
                  } catch {
                    // Best effort; the lock connection is disposed on acquire failure.
                  }
                }
                throw new MigrationLockUnsupportedError(
                  `MySQL server is read-only (@@global.read_only=${String(
                    rawReadOnly
                  )}); refusing to treat GET_LOCK as a distributed lock`
                );
              }

              if (result === 1) {
                lockAcquired = true;
                break;
              }

              if (result === 0) {
                sawWaiting = true;
                hooks.onWaiting();

                const now = Date.now();
                if (timeoutSeconds !== undefined && (timeoutSeconds <= 0 || now >= waitDeadline)) {
                  throw new MigrationLockTimeoutError(
                    `Timed out after ${timeoutSeconds}s waiting to acquire MySQL migration lock "${lockName}".`
                  );
                }

                if (now >= nextLogAt) {
                  const waitedSeconds = Math.floor((now - waitStartedAt) / 1000);
                  this.db.logger?.info(
                    `Waiting for MySQL migration lock "${lockName}" (${waitedSeconds}s elapsed)...`
                  );
                  nextLogAt = now + waitLogIntervalMs;
                }

                const sleepMs =
                  timeoutSeconds === undefined
                    ? pollIntervalMs
                    : Math.min(pollIntervalMs, Math.max(0, waitDeadline - now));
                await sleep(sleepMs);
                continue;
              }

              throw new MigrationLockUnsupportedError(
                `Failed to acquire MySQL migration lock "${lockName}" (GET_LOCK returned ${String(
                  rawValue
                )}).`
              );
            }

            return true;
          } catch (error) {
            if (sawWaiting && !(error instanceof MigrationLockTimeoutError)) {
              throw new MigrationLockConnectionLostError(lockName, error);
            }
            throw error;
          }
        },
        keepAlive: {
          intervalMs: keepAliveIntervalMs,
          timeoutMs: 80_000,
          ping: async (conn) => {
            const [rows] = (await this.db.connection
              .raw('SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS held', [mysqlLockName])
              .connection(conn)) as [Array<{ held?: unknown }> | undefined];
            const held = parseMysqlLockResult(rows?.[0]?.held);

            if (held !== 1) {
              throw new Error(
                `MySQL migration lock "${lockName}" is no longer held by this connection (IS_USED_LOCK check returned ${String(
                  rows?.[0]?.held
                )})`
              );
            }
          },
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
