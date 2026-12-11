/**
 * The data move's start: the start control, then what the first boot leaves behind before the
 * schema sync. The starts that find earlier work are in `migrate-resume.api-test.ts`, the cases
 * after the schema sync in `migrate-schema-sync.api-test.ts` and the starts that stop part way in
 * `migrate-stops-*.api-test.ts`, each on a worker of its own.
 *
 * One app serves the file. The first group starts from the project the app was set up with, the
 * second from a seed made again on the same app (`reseedUsersPermissionsProject`), and each boot
 * is a restart with the files the case needs.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { dbOf, migrate, migrateFails, migrationRecord } from '../utils/migration-app';
import { storedRecord as storedRecordOf } from '../utils/migrate-kit';
import {
  reseedUsersPermissionsProject,
  setupUsersPermissionsProject,
  type FixtureUser,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

let ctx: UsersPermissionsProjectApp;

const db = () => dbOf(ctx);
const project = () => ctx.project;

/** The migration record as the database holds it, which needs no server */
const storedRecord = () => storedRecordOf(ctx);

beforeAll(async () => {
  ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-migrate-start' });
});

afterAll(stopAllServers);

describe('migration from users-permissions: start control', () => {
  it('refuses to start when users-permissions holds users and the migration was not asked for, and changes nothing', async () => {
    expect(await migrateFails(ctx, { migration: { fromUsersPermissions: null } })).toMatch(
      /migration\.fromUsersPermissions/
    );

    const state = {
      users: await db().count('up_users'),
      stagingTables: (await db().tables('eu_stg_')).length,
    };

    expect(state).toEqual({ users: Object.keys(project().users).length, stagingTables: 0 });
  });

  it('aborts before any change when duplicates are set to abort', async () => {
    const mysql = (await db().kind()) === 'mysql';
    const usernameGroups = mysql ? 0 : 1;

    expect(await migrateFails(ctx, { migration: { duplicates: 'abort' } })).toMatch(
      new RegExp(
        `1 email group and ${usernameGroups} username group${usernameGroups === 1 ? '' : 's'}`
      )
    );

    const state = {
      users: await db().count('up_users'),
      renamed: await db().hasTable('eu_users'),
      record: await storedRecord(),
    };

    expect(state.users).toBe(Object.keys(project().users).length);
    expect(state.renamed).toBe(false);
    expect(state.record).toBeUndefined();
  });
});

describe('migration from users-permissions: before the schema sync', () => {
  const userRow = (key: FixtureUser) =>
    db().first({ table: 'eu_users', where: { id: project().users[key].id } });

  beforeAll(async () => {
    await reseedUsersPermissionsProject(ctx);
    await migrate(ctx);
  });

  it('keeps every user, their numeric ids and documentIds', async () => {
    const rows = await db().rows({ table: 'eu_users', select: ['id', 'document_id'] });
    const fixtures = Object.values(project().users);

    expect(rows).toHaveLength(fixtures.length);

    for (const user of fixtures) {
      expect(rows).toContainEqual({ id: user.id, document_id: user.documentId });
    }
  });

  it('lowercases emails and moves the newer duplicate aside', async () => {
    expect((await userRow('alice'))?.email).toBe('alice@example.com');
    expect((await userRow('aliceDuplicate'))?.email).toBe(
      `alice+dup${project().users.aliceDuplicate.id}@users.invalid`
    );
    expect((await userRow('bob'))?.email).toBe('bob@example.com');
  });

  it('lowercases usernames, keeps the spelling in displayUsername, and suffixes a collision', async () => {
    const alice = await userRow('alice');

    expect([alice?.username, alice?.display_username]).toEqual(['alice', 'Alice']);
    expect((await userRow('erin'))?.username).toBe('erin');

    // MySQL compares caselessly and holds no second ERIN
    if (project().users.erinUpper) {
      const upper = await userRow('erinUpper');

      expect([upper?.username, upper?.display_username]).toEqual([
        `erin_${project().users.erinUpper.id}`,
        'ERIN',
      ]);
    }
  });

  it('makes role names unique', async () => {
    const names = await db().pluck(
      {
        table: 'eu_roles',
        whereIn: { id: [project().roles.editors.id, project().roles.editorsLower.id] },
        orderBy: 'id',
      },
      'name'
    );

    expect(names).toEqual(['Editors', 'editors (2)']);
  });

  it('keeps a user link table the profile does not declare in staging', async () => {
    const record = await migrationRecord(ctx.server);
    const staged = Object.entries(record.staged).find(
      ([, from]) => from === 'up_users_favorites_lnk'
    );

    expect(staged).toBeDefined();

    const rows = await db().rows({ table: staged![0] });

    expect(rows.filter((row) => row.user_id === project().users.alice.id)).toHaveLength(2);

    // Every other users-permissions table is staged too, and nothing is left under its own name
    const state = { staging: await db().tables('eu_stg_'), old: await db().tables('up_') };

    // The post-sync copies the tables the profile declares and drops them
    expect(state.staging.sort()).toEqual(
      Object.keys(record.staged)
        .filter((name) => !record.carried.copied.includes(name))
        .sort()
    );
    expect(state.old).toEqual([]);
  });

  it('keeps the avatar row through the start, typed for the profile', async () => {
    const rows = await db().rows({
      table: 'files_related_mph',
      where: { related_id: project().users.alice.id, field: 'avatar' },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      file_id: project().ids.file,
      related_type: 'plugin::end-users.profile',
    });
  });

  it('leaves no index named after a users-permissions table on the renamed ones', async () => {
    const names = [
      ...(await db().indexNames('eu_users')),
      ...(await db().indexNames('eu_roles')),
      ...(await db().indexNames('eu_users_roles_lnk')),
    ];

    expect(names.filter((name) => name.startsWith('up_'))).toEqual([]);
  });

  it('records the step', async () => {
    const record = await migrationRecord(ctx.server);

    expect(record.status).toBe('completed');
    expect(record.completedSteps).toContain('pre-sync');
    expect(record.cutoverAt).toEqual(expect.any(String));
  });
});
