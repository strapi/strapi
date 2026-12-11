/**
 * A migration and a rollback at the size of a large project, timed. It runs with 2,000 users on
 * every run, so a regression in bulk insert, batching or rollback shows up on each pull request.
 * `END_USERS_REHEARSAL_USERS` raises it (the number of users to add to the seeded project), and
 * prints the times the README and the report's estimate are built from:
 *
 *   END_USERS_REHEARSAL_USERS=100000 yarn test tests/plugins/end-users/migration/rehearsal
 *
 * (from `tests-next/api`). A start of the server may then take longer than the shared default, so
 * the timeout of a start follows the size.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { dbOf, migrate, migrateFails } from '../utils/migration-app';
import {
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

const SIZED = Boolean(process.env.END_USERS_REHEARSAL_USERS);
const USERS = Number(process.env.END_USERS_REHEARSAL_USERS || 2000);
const UP_USER = 'plugin::users-permissions.user';
const HOUR = 60 * 60 * 1000;

describe(`rehearsal: ${USERS} users`, () => {
  let ctx: UsersPermissionsProjectApp;
  let before: number[];
  let migrateMs = 0;
  let rollbackMs = 0;

  /** Users, users with a password, and avatar rows, in the tables of whichever plugin owns the users */
  const tally = async (users: string, owner: string) => {
    const db = dbOf(ctx);

    return [
      await db.count(users),
      await db.count(users, { whereNotNull: 'password' }),
      await db.count('files_related_mph', { where: { related_type: owner, field: 'avatar' } }),
    ];
  };

  beforeAll(
    async () => {
      ctx = await setupUsersPermissionsProject({
        name: 'end-users-migration-rehearsal',
        // Booting on a large project takes longer than the shared default allows
        serverTimeout: SIZED ? 2 * HOUR : undefined,
      });

      // Users & Permissions is the app that is running: the users go into its tables
      await dbOf(ctx).addUsers({
        total: USERS,
        aliceId: ctx.project.users.alice.id,
        ownerType: UP_USER,
      });
      before = await tally('up_users', UP_USER);
    },
    SIZED ? 2 * HOUR : undefined
  );

  afterAll(stopAllServers);

  it(
    'migrates the users, and rolls them back, with every row accounted for',
    async () => {
      const started = Date.now();

      await migrate(ctx);
      migrateMs = Date.now() - started;

      const db = dbOf(ctx);
      const migrated = await tally('eu_users', 'plugin::end-users.profile');
      const profiles = await db.count('eu_profiles');
      const accounts = await db.count('eu_accounts', { where: { provider_id: 'credential' } });

      expect(migrated[0]).toBe(before[0]);
      expect(profiles).toBe(before[0]);
      expect(migrated[1]).toBe(before[1]);
      expect(accounts).toBe(before[1]);
      expect(migrated[2]).toBe(before[2]);

      const rollingBack = Date.now();

      // The start that rolls back stops itself once it has
      expect(await migrateFails(ctx, { migration: { rollback: true } })).toMatch(
        /migration\.rollback/
      );
      rollbackMs = Date.now() - rollingBack;

      const after = await tally('up_users', UP_USER);

      expect(after).toEqual(before);

      if (SIZED) {
        console.log(
          `rehearsal ${await db.kind()}: ${before[0]} users, migrated start ${(migrateMs / 1000).toFixed(1)} s, rollback start ${(rollbackMs / 1000).toFixed(1)} s`
        );
      }
    },
    SIZED ? 2 * HOUR : undefined
  );
});
