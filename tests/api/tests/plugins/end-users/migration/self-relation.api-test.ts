/**
 * A relation from the Users & Permissions user to the user itself (friends): its link table names
 * the two sides `user_id` and `inv_user_id`, the profile's `profile_id` and `user_id`. Every link
 * has to arrive on the right side, and the rollback has to give the table its two columns back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryDb, stopAllServers } from '@strapi/tests-shared';

import { dbOf, migrate, migrateFails } from '../utils/migration-app';
import {
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

const UP_USER = 'plugin::users-permissions.user';

type Pair = [number, number];

const sorted = (pairs: Pair[]): Pair[] => [...pairs].sort((a, b) => a[0] - b[0] || a[1] - b[1]);

describe('migration from users-permissions: a relation from the user to the user', () => {
  let ctx: UsersPermissionsProjectApp;
  let pairs: Pair[];

  beforeAll(async () => {
    ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-self', friends: true });

    const { alice, bob, carol, dave } = ctx.project.users;
    const friends: Array<[number, number[]]> = [
      [alice.id, [bob.id, carol.id]],
      [bob.id, [alice.id, dave.id]],
    ];

    pairs = sorted(friends.flatMap(([id, ids]) => ids.map((other): Pair => [id, other])));

    // Users & Permissions is the app that is running: the links go in through it
    for (const [id, ids] of friends) {
      await queryDb(ctx.server, UP_USER, 'update', { where: { id }, data: { friends: ids } });
    }
  });

  afterAll(stopAllServers);

  it('carries each user’s links to the profile, two per user, to the right side', async () => {
    await migrate(ctx);

    const rows = await dbOf(ctx).rows({ table: 'eu_profiles_friends_lnk' });

    expect(sorted(rows.map((row) => [Number(row.profile_id), Number(row.user_id)]))).toEqual(pairs);
  });

  it('gives Users & Permissions its link table back with both sides, as it was', async () => {
    expect(await migrateFails(ctx, { migration: { rollback: true } })).toMatch(/rolled back/);

    // The start that rolled back stopped itself: the database is read with no server on it
    const rows = await dbOf(ctx).rows({ table: 'up_users_friends_lnk' });

    expect(sorted(rows.map((row) => [Number(row.user_id), Number(row.inv_user_id)]))).toEqual(
      pairs
    );
  });
});
