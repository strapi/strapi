import type { Core } from '@strapi/types';

import { PLUGIN_ID } from '../constants';

const CONFIG = `plugin::${PLUGIN_ID}.migration`;

/**
 * The `migration` group of `config/plugins.ts`, with every default filled in. All five keys are
 * config: they are read-only in the admin, and a change reaches production through a deploy.
 *
 * - `fromUsersPermissions`: `true` runs the migration from Users & Permissions when the
 *   application starts, `'check'` only reports what it would do (dormant: nothing is created or
 *   written but the report), `false` and `null` (not set) leave it alone.
 * - `duplicates`: what to do with users who share an email address or a username once case is
 *   ignored: keep the oldest and report the rest, or stop.
 * - `registrationFields`: the sign-up fields to keep, `null` to decide from the profile.
 * - `rollback`: undo the migration on the next start.
 * - `cleanup`: after the migration is complete and compat.usersPermissions is off, delete the old
 *   users-permissions data that was kept for the way back (password hashes and reset tokens
 *   included). Off by default: the data stays until this is `true`.
 */
export interface MigrationConfig {
  fromUsersPermissions: boolean | 'check' | null;
  duplicates: 'keep-oldest' | 'abort';
  registrationFields: string[] | null;
  rollback: boolean;
  cleanup: boolean;
}

export const DUPLICATES_MODES = ['keep-oldest', 'abort'] as const;

/** At most this many registration fields, each at most `MAX_FIELD_LENGTH` characters */
export const MAX_REGISTRATION_FIELDS = 100;
export const MAX_FIELD_LENGTH = 255;

export const readMigrationConfig = (strapi: Core.Strapi): MigrationConfig => {
  const read = (key: string) => strapi.config.get<unknown>(`${CONFIG}.${key}`);

  const from = read('fromUsersPermissions');
  const duplicates = read('duplicates');
  const fields = read('registrationFields');

  return {
    fromUsersPermissions: typeof from === 'boolean' || from === 'check' ? from : null,
    duplicates: duplicates === 'abort' ? 'abort' : 'keep-oldest',
    registrationFields:
      Array.isArray(fields) && fields.every((field) => typeof field === 'string')
        ? (fields as string[])
        : null,
    rollback: read('rollback') === true,
    cleanup: read('cleanup') === true,
  };
};

/**
 * The user columns the user type declares while it carries the old data (`password`, `provider`,
 * `confirmed`, `blocked` and the confirmation token).
 */
export const LEGACY_USER_COLUMNS: readonly string[] = [
  'password',
  'provider',
  'confirmed',
  'blocked',
  'confirmation_token',
];

/**
 * Whether the user type declares the columns Users & Permissions made, from the migration config:
 * after a migration they stay declared until `migration.cleanup` is set, because compatibility
 * mode reads them and so does a rollback. A column the schema no longer declares is dropped by the
 * schema sync, which would delete the old data whatever `migration.cleanup` says. They are
 * declared only while `migration.fromUsersPermissions` is `true`, so removing that setting after a
 * migration drops them: the start refuses instead (`decideMigration`).
 */
export const declaresLegacyUserColumns = (config: MigrationConfig): boolean =>
  config.fromUsersPermissions === true && !config.cleanup;

export const keepsLegacyUserColumns = (strapi: Core.Strapi): boolean =>
  declaresLegacyUserColumns(readMigrationConfig(strapi));

/** The dormant mode: the check only, no table, route or write besides the report */
export const isCheckMode = (strapi: Core.Strapi): boolean =>
  readMigrationConfig(strapi).fromUsersPermissions === 'check';
