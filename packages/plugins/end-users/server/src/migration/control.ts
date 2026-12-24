import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { Core } from '@strapi/types';
import type { Database } from '@strapi/database';

import { readCompatConfig } from '../compat/config';
import { PLUGIN_ID } from '../constants';
import { declaresLegacyUserColumns, LEGACY_USER_COLUMNS, readMigrationConfig } from './config';
import type { MigrationConfig } from './config';
import { runCleanup } from './cleanup';
import { claimPreSync, runPreSync } from './pre-sync';
import { claimMigration, readRecord, releaseMigration } from './record';
import type { MigrationRecord } from './record';
import { runRollback } from './rollback';

const UP_PLUGIN = 'users-permissions';
const UP_USERS_TABLE = 'up_users';
const EU_USERS_TABLE = 'eu_users';
const STORE_TABLE = 'strapi_core_store_settings';

/** What the start decides from: the config, the stored record and what the database holds */
export interface MigrationState {
  config: MigrationConfig;
  compat: boolean;
  /** The Users & Permissions plugin is loaded in this start */
  upLoaded: boolean;
  record: MigrationRecord | null;
  upUsersTable: boolean;
  /** `null` when the table does not exist */
  euUsersRows: number | null;
  /** Rows across every `eu_` table, so roles and permissions count too; `null` when there is none */
  euRows: number | null;
  /** The user table holds at least one of the columns Users & Permissions made (`LEGACY_USER_COLUMNS`) */
  legacyUserColumns: boolean;
}

export type MigrationDecision =
  | {
      kind: 'none';
      /**
       * Set for a completed migration whose old data is still there: `kept` when compat is off and
       * `migration.cleanup` is not set, `compat-needs-data` when it is set but compat is on
       */
      note?: 'kept' | 'compat-needs-data';
    }
  | { kind: 'check' }
  | { kind: 'migrate'; attempt: number }
  | { kind: 'rollback' }
  | { kind: 'cleanup' }
  | { kind: 'refuse'; message: string };

const refuse = (message: string): MigrationDecision => ({ kind: 'refuse', message });

const ROLLED_BACK_WHILE_SET =
  'The migration was rolled back, and migration.rollback is still set. Revert the commit that ' +
  'switched the config to end-users, or remove migration.rollback to migrate again, then deploy again.';

const ROLLED_BACK =
  'The migration was rolled back. Revert the commit that switched the config to end-users, or, to ' +
  'migrate again, set migration.fromUsersPermissions to true, then deploy again.';

const COLUMNS_WOULD_BE_DROPPED =
  'The old users-permissions columns of the user table (password, provider, confirmed, blocked ' +
  'and confirmation_token) are still there, and starting now would drop them with the schema ' +
  'sync, taking the password hashes with them. ';

/**
 * The start would drop the columns the compatibility mode and a rollback need: the migration is
 * not cleaned up, compat is off and the config no longer declares them. A completed migration may
 * go on with `migration.cleanup`; one in progress needs the hashes to finish, so only the setting
 * brings the columns back.
 */
const droppedColumns = (status: 'completed' | 'in-progress', cleanupSet: boolean) => {
  if (status === 'completed') {
    return refuse(
      `${COLUMNS_WOULD_BE_DROPPED}Set migration.fromUsersPermissions: true again to keep them, or ` +
        'set migration.cleanup: true to delete them on purpose, then deploy again.'
    );
  }

  const way = cleanupSet
    ? 'Remove migration.cleanup until the migration has finished: it needs them to finish.'
    : 'Set migration.fromUsersPermissions: true again: the migration needs them to finish.';

  return refuse(`${COLUMNS_WOULD_BE_DROPPED}${way} Then deploy again.`);
};

const ROLLBACK_INTERRUPTED =
  'The migration cannot start: a rollback was interrupted; set migration.rollback: true to finish it, ' +
  'then deploy again.';

export const decideMigration = (state: MigrationState): MigrationDecision => {
  const { config, compat, upLoaded, record, upUsersTable, euUsersRows, euRows, legacyUserColumns } =
    state;
  const from = config.fromUsersPermissions;
  const notCleanedUp = record !== null && record.cleanedUpAt === null;
  // The rollback marks its start before its first rename, which MySQL commits on its own
  // The schema sync that follows drops every column the config no longer declares. With compat off,
  // the old data kept and its columns undeclared, it would delete the old password hashes
  const atRisk = notCleanedUp && !compat && legacyUserColumns && !declaresLegacyUserColumns(config);
  const interrupted =
    record !== null && record.rollbackStartedAt !== null && record.status !== 'rolled-back';

  if (from === 'check') {
    // Sync drops the end-users tables the dormant plugin has no types for: only empty ones may go.
    // A rolled-back migration has none: its `eu_users` went with the rollback.
    if (
      upLoaded &&
      ((euRows !== null && euRows > 0) || (record !== null && record.status !== 'rolled-back'))
    ) {
      return refuse(
        'migration.fromUsersPermissions is "check", but this database already holds end-users data ' +
          '(a table such as eu_users or eu_roles has rows, or a migration is recorded), and check mode would drop those tables. ' +
          'Set migration.fromUsersPermissions to false or remove it, and disable users-permissions, ' +
          'to keep running end-users, or restore a database without them.'
      );
    }

    return upLoaded
      ? { kind: 'check' }
      : refuse(
          'migration.fromUsersPermissions is "check", which reads users-permissions while it runs, ' +
            'and sync would drop its tables without it. Enable users-permissions again, or set ' +
            'migration.fromUsersPermissions to true to migrate.'
        );
  }

  if (upLoaded) {
    return { kind: 'none' };
  }

  if (config.rollback) {
    // A migration that stopped part-way rolls back from whatever it reached
    if (record && record.status !== 'rolled-back' && notCleanedUp && (compat || interrupted)) {
      return { kind: 'rollback' };
    }

    if (record?.status === 'rolled-back') {
      return refuse(ROLLED_BACK_WHILE_SET);
    }

    if (record === null) {
      return refuse(
        'migration.rollback is set but there is nothing to roll back: no migration has run. ' +
          'Remove migration.rollback.'
      );
    }

    return refuse(
      notCleanedUp
        ? 'migration.rollback is set but cannot be honored: the compatibility mode ' +
            '(compat.usersPermissions) is off, so sign-ups and password changes since are not in ' +
            'the old tables. Restore a backup instead.'
        : 'migration.rollback is set but cannot be honored: the old users-permissions tables were ' +
            'cleaned up (migration.cleanup was set). Restore a backup instead.'
    );
  }

  if (interrupted) {
    return refuse(ROLLBACK_INTERRUPTED);
  }

  if (record?.status === 'rolled-back') {
    return upUsersTable && from === true
      ? { kind: 'migrate', attempt: record.attempt + 1 }
      : refuse(ROLLED_BACK);
  }

  if (record?.status === 'completed') {
    if (!notCleanedUp) {
      return { kind: 'none' };
    }

    // The compatibility mode still reads the old data, and the cleanup is the only thing that
    // makes the way back a backup, so it waits for both: compat off and the setting on
    if (compat) {
      return config.cleanup ? { kind: 'none', note: 'compat-needs-data' } : { kind: 'none' };
    }

    if (config.cleanup) {
      return { kind: 'cleanup' };
    }

    return atRisk ? droppedColumns('completed', false) : { kind: 'none', note: 'kept' };
  }

  if (record?.status === 'in-progress') {
    if (atRisk) {
      return droppedColumns('in-progress', config.cleanup);
    }

    return { kind: 'migrate', attempt: Math.max(record.attempt, 1) };
  }

  if (upUsersTable) {
    if (from === true) {
      // The two plugins are never loaded together outside check mode, which creates no tables:
      // an eu_users table next to up_users, empty or not, did not come from a supported start
      return euUsersRows !== null
        ? refuse(
            'migration.fromUsersPermissions is true, but eu_users already exists next to the ' +
              'users-permissions tables, so the migration would mix two user tables. Restore a ' +
              'database that has only the users-permissions tables, or set it to false.'
          )
        : { kind: 'migrate', attempt: 1 };
    }

    if (from === null) {
      return refuse(
        'The users-permissions tables exist and the migration was not asked for. Set ' +
          'migration.fromUsersPermissions to true to migrate (the project files do), or to false ' +
          'to drop the old tables.'
      );
    }
  }

  return { kind: 'none' };
};

/** Thrown to stop the start: a refusal, or a rollback that has finished */
export class MigrationStop extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationStop';
  }
}

export interface MigrationContext {
  strapi: Core.Strapi;
  config: MigrationConfig;
  compat: boolean;
  record: MigrationRecord | null;
  owner: string;
  /** The attempt this start runs: 1, or one more than the last that was rolled back */
  attempt: number;
  now: () => Date;
}

export type MigrationStepFn = (
  trx: Knex.Transaction,
  db: Database,
  ctx: MigrationContext
) => Promise<void>;

export interface MigrationSteps {
  preSync: MigrationStepFn;
  rollback: MigrationStepFn;
  cleanup: MigrationStepFn;
}

/**
 * Gives the claim back on the way out of a start that failed, and waits for it. The failed start
 * closes the database once the error reaches it, which cuts off a release still in flight: on
 * MySQL and MariaDB the next start then waited 15 minutes for the claim to run out. A release that
 * fails is logged, and the start's own error is the one that goes on.
 */
const giveClaimBack = async (strapi: Core.Strapi, owner: string): Promise<void> => {
  try {
    await releaseMigration(strapi, owner);
  } catch (releaseError) {
    strapi.log.warn(
      `${PLUGIN_ID}: the migration claim could not be released (${String(releaseError instanceof Error ? releaseError.name : 'error')}); it runs out by itself`
    );
  }
};

/**
 * Ends the migration's transaction before its error is thrown. The release needs a connection of
 * its own, and the transaction holds the only one on SQLite, and on the other databases a lock on
 * the record's row: waited for inside it, the release would wait forever. The internal migration
 * runner rolls back a transaction only if it is still open, so ending it here changes nothing else.
 */
const endTransaction = async (trx: Knex.Transaction): Promise<void> => {
  if (trx.isCompleted()) {
    return;
  }

  try {
    await trx.rollback();
  } catch {
    // The database ended it already (a MySQL deadlock rolls the whole transaction back)
  }
};

/**
 * The rows held by every table the end-users plugin owns (`eu_` prefix: users, roles, permissions,
 * sessions and the rest), or `null` when the database has none of them.
 */
export const countEndUsersRows = async (strapi: Core.Strapi): Promise<number | null> => {
  const tables = (await strapi.db.dialect.schemaInspector.getTables()).filter((name) =>
    name.startsWith('eu_')
  );

  if (tables.length === 0) {
    return null;
  }

  let total = 0;

  for (const table of tables) {
    const row = await strapi.db.connection(table).count({ count: '*' }).first();

    total += Number(row?.count ?? 0);
  }

  return total;
};

const readState = async (strapi: Core.Strapi): Promise<MigrationState> => {
  // A schema builder accumulates what is called on it: each question gets its own
  const hasTable = (name: string) => strapi.db.getSchemaConnection().hasTable(name);
  const upUsersTable = await hasTable(UP_USERS_TABLE);
  let euUsersRows: number | null = null;

  if (await hasTable(EU_USERS_TABLE)) {
    const row = await strapi.db.connection(EU_USERS_TABLE).count({ count: '*' }).first();

    euUsersRows = Number(row?.count ?? 0);
  }

  // Whether the user table still holds any of the columns Users & Permissions made
  let legacyUserColumns = false;

  if (euUsersRows !== null) {
    for (const column of LEGACY_USER_COLUMNS) {
      if (await strapi.db.getSchemaConnection().hasColumn(EU_USERS_TABLE, column)) {
        legacyUserColumns = true;
        break;
      }
    }
  }

  return {
    config: readMigrationConfig(strapi),
    compat: readCompatConfig(strapi).usersPermissions,
    upLoaded: Boolean(strapi.plugin(UP_PLUGIN)),
    // A first start has no core store yet: the record is read before sync makes it
    record: (await hasTable(STORE_TABLE)) ? await readRecord(strapi) : null,
    upUsersTable,
    euUsersRows,
    euRows: await countEndUsersRows(strapi),
    legacyUserColumns,
  };
};

/**
 * Registers the start control: one `beforeSync` handler that decides from the config and the stored
 * record whether this start refuses, migrates (an internal migration that runs inside this start's
 * `sync()`, before the schema diff), rolls back, cleans up, or leaves things alone.
 */
export const registerMigrationControl = (
  strapi: Core.Strapi,
  steps: Partial<MigrationSteps> = {}
): void => {
  const run: MigrationSteps = {
    preSync: steps.preSync ?? runPreSync,
    rollback: steps.rollback ?? runRollback,
    cleanup: steps.cleanup ?? runCleanup,
  };

  strapi.hook('strapi::content-types.beforeSync').register(async () => {
    const state = await readState(strapi);
    const decision = decideMigration(state);
    const ctx: MigrationContext = {
      strapi,
      config: state.config,
      compat: state.compat,
      record: state.record,
      owner: randomUUID(),
      attempt: decision.kind === 'migrate' ? decision.attempt : 1,
      now: () => new Date(),
    };

    switch (decision.kind) {
      case 'migrate': {
        const refusal = await claimPreSync(strapi, state.config, ctx.owner);

        if (refusal) {
          throw new MigrationStop(refusal);
        }

        await strapi.db.migrations.providers.internal.register({
          name: `end-users-from-users-permissions-${decision.attempt}`,
          async up(trx: Knex.Transaction, db: Database) {
            try {
              await run.preSync(trx, db, ctx);
            } catch (error) {
              await endTransaction(trx);
              await giveClaimBack(strapi, ctx.owner);
              throw error;
            }
          },
          down: () => Promise.resolve(),
        });
        break;
      }
      case 'rollback':
        // Taken outside the transaction, so another start that reads the record sees it
        if (!(await claimMigration(strapi, ctx.owner))) {
          throw new MigrationStop(
            'Another start holds the migration right now. Wait a few minutes and deploy again.'
          );
        }

        try {
          await strapi.db.transaction(({ trx }) => run.rollback(trx, strapi.db, ctx));
        } catch (error) {
          // The transaction has ended by now, so the release can be waited for
          await giveClaimBack(strapi, ctx.owner);
          throw error;
        }

        throw new MigrationStop(
          'The migration was rolled back. Revert the commit that switched the config to end-users, ' +
            'remove migration.rollback, and deploy again.'
        );
      case 'cleanup':
        // The cleanup drops tables and columns, so it takes the claim like the migration does
        if (!(await claimMigration(strapi, ctx.owner))) {
          throw new MigrationStop(
            'Another start holds the migration right now. Wait a few minutes and deploy again.'
          );
        }

        try {
          await strapi.db.transaction(({ trx }) => run.cleanup(trx, strapi.db, ctx));
        } finally {
          await giveClaimBack(strapi, ctx.owner);
        }
        break;
      case 'refuse':
        throw new MigrationStop(decision.message);
      default:
        if (decision.kind === 'none' && decision.note === 'kept') {
          strapi.log.warn(
            `${PLUGIN_ID}: the old users-permissions data (including password hashes and reset ` +
              'tokens) is still in the database. Set migration.cleanup to true to delete it; ' +
              'after that the way back is a backup.'
          );
        }

        if (decision.kind === 'none' && decision.note === 'compat-needs-data') {
          strapi.log.warn(
            `${PLUGIN_ID}: migration.cleanup is true, but the old users-permissions data is not ` +
              'deleted while compat.usersPermissions is on, because the compatibility mode still ' +
              'needs it. Turn compat.usersPermissions off to let the cleanup run.'
          );
        }

        if (
          decision.kind === 'none' &&
          !state.upLoaded &&
          state.upUsersTable &&
          state.config.fromUsersPermissions === false &&
          state.record === null
        ) {
          strapi.log.warn(
            `${PLUGIN_ID}: the users-permissions tables are still in the database and ` +
              'migration.fromUsersPermissions is false, so they will be dropped.'
          );
        }
    }
  });
};
