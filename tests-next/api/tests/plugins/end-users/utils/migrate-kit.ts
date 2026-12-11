import { expect } from 'vitest';

import { dbOf, migrate, migrateFails, migrationRecord } from './migration-app';
import {
  reseedUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from './users-permissions-project';

/**
 * What the files of "a start that stops part way" share (`migration/migrate-stops-*.api-test.ts`):
 * each makes the migration's start fail on one kind of SQL statement, then starts again and checks
 * that it finishes with what an uninterrupted start makes. The app is the file's own; the files
 * run on parallel workers.
 */

/**
 * The timeout of a case that boots the app several times (the project seeded again, a start that
 * stops, the start that finishes): about 35 seconds alone, and nearly the default timeout of a
 * minute when many apps start at once on one machine.
 */
export const SEVERAL_BOOTS = 180_000;

export const RECORD_KEY = 'plugin_end-users_migration';

/** The migration record as the database holds it, which needs no server */
export const storedRecord = async (ctx: UsersPermissionsProjectApp) => {
  const row = await dbOf(ctx).first({
    table: 'strapi_core_store_settings',
    where: { key: RECORD_KEY },
  });

  return row ? JSON.parse(row.value) : undefined;
};

/** An insert into this table, however the database quotes it: not one that only mentions it */
export const insertInto = (table: string): RegExp =>
  new RegExp(`^insert\\s+into\\s+[^\\s(]*\\b${table}\\W?\\s*\\(`, 'i');

export const stopsPartWay = (getCtx: () => UsersPermissionsProjectApp) => {
  const db = () => dbOf(getCtx());

  /** What the database holds, a table that is not there counting as nothing */
  const counts = async () => {
    const roles = (await db().hasTable('eu_roles'))
      ? await db().rows({ table: 'eu_roles', orderBy: 'id', select: ['id', 'type'] })
      : [];

    return {
      users: await db().count('eu_users'),
      profiles: await db().count('eu_profiles'),
      accounts: await db().count('eu_accounts'),
      links: await db().count('eu_profiles_user_lnk'),
      permissions: await db().count('eu_permissions'),
      components: await db().count('eu_profiles_cmps'),
      media: await db().count('files_related_mph', {
        where: { related_type: 'plugin::end-users.profile' },
      }),
      roleTypes: roles.map((role) => `${role.id}:${role.type}`),
    };
  };

  let reference: Awaited<ReturnType<typeof counts>>;

  /** The migration record's steps, as the stopped start left them */
  const stepsDone = async (): Promise<string[]> =>
    (await storedRecord(getCtx()))?.completedSteps ?? [];

  /** The claim on the migration as the database holds it, `null` when nobody holds it */
  const heldClaim = async (): Promise<unknown> => (await storedRecord(getCtx()))?.claim ?? null;

  /**
   * A start that fails on a statement. It has given its claim back by the time it has failed: a
   * claim it still held would make the next start wait 15 minutes for it to run out.
   */
  const stopAt = async (pattern: RegExp) => {
    expect(await migrateFails(getCtx(), { failStatements: pattern })).toMatch(/injected stop/);
    expect(await heldClaim()).toBeNull();
  };

  const finishes = async () => {
    await migrate(getCtx());

    expect(await migrationRecord(getCtx().server)).toMatchObject({ status: 'completed' });
    expect(await counts()).toEqual(reference);

    // One account per user and provider, and one profile per user
    expect(await db().duplicates('eu_accounts', ['provider_id', 'account_id'])).toEqual([]);
    expect(await db().duplicates('eu_profiles_user_lnk', ['user_id'])).toEqual([]);
  };

  return {
    counts,
    stepsDone,
    heldClaim,
    stopAt,
    finishes,
    /** What an uninterrupted start makes, to compare each resumed one with */
    reference: () => reference,
    /** On the file's own app, whose project nothing has touched: one uninterrupted start */
    async measureReference() {
      await migrate(getCtx());

      reference = await counts();
      expect(reference.components).toBeGreaterThan(0);
      expect(reference.media).toBeGreaterThan(0);
    },
    /** A project nothing has touched, for the start that is about to stop */
    resumes: () => reseedUsersPermissionsProject(getCtx()),
  };
};
