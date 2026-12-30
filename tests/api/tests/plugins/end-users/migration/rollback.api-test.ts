/**
 * The way back and the end: a rollback while the compatibility mode is on returns the project to
 * Users & Permissions from its state now, and a start with the mode off and `migration.cleanup` set
 * cleans up after it.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documents, queryDb, stopAllServers } from '@strapi/tests-shared';

import { createClient, type Client } from '../../../helpers';
import { bearer, TEST_PASSWORD } from '../utils/constants';
import {
  callService,
  checkMode,
  contentTypeUids,
  dbOf,
  migrate,
  migrateFails,
  migrationRecord,
  usersPermissionsAgain,
} from '../utils/migration-app';
import {
  ORIGIN,
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

const UP = 'plugin::users-permissions';
const UP_USER = `${UP}.user`;
const MEMO = 'api::memo.memo';
const RECORD_KEY = 'plugin_end-users_migration';

type Row = Record<string, any>;

describe('rollback and cleanup', () => {
  let ctx: UsersPermissionsProjectApp;
  let rq: Client;
  // Built at run time: no password-shaped literal in the source
  const changedPassword = `${randomBytes(9).toString('base64url')}Aa1`;
  const ginaPassword = `${randomBytes(9).toString('base64url')}Aa1`;
  const erinPassword = `${randomBytes(9).toString('base64url')}Aa1`;

  const db = () => dbOf(ctx);
  /** The record as the database holds it, which needs no server */
  const storedRecord = async () =>
    JSON.parse(
      (await db().first({ table: 'strapi_core_store_settings', where: { key: RECORD_KEY } }))?.value
    );

  beforeAll(async () => {
    ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-rollback' });
    await migrate(ctx);

    rq = createClient(ctx.server);

    const { project } = ctx;
    const signedIn = await rq.post('/api/auth/local', {
      body: { identifier: 'alice@example.com', password: TEST_PASSWORD },
    });

    expect(signedIn.status).toBe(200);

    // After the cutover: alice changes her password, gina signs up, alice's profile changes and an
    // admin gives Editors one more action
    const changed = await rq.post('/api/auth/change-password', {
      headers: bearer(signedIn.body.jwt),
      body: {
        currentPassword: TEST_PASSWORD,
        password: changedPassword,
        passwordConfirmation: changedPassword,
      },
    });

    expect(changed.status).toBe(200);

    const registered = await rq.post('/api/auth/local/register', {
      body: {
        username: 'gina',
        email: 'gina@example.com',
        password: ginaPassword,
        company: 'Gina Co',
      },
    });

    expect(registered.status).toBe(200);

    await db().update(
      'eu_profiles',
      { where: { id: project.users.alice.id } },
      { company: 'Acme 2' }
    );
    await callService(
      ctx.server,
      { plugin: 'end-users', service: 'permission' },
      'applyDiff',
      project.roles.editors.documentId,
      {
        create: [{ action: `${MEMO}.delete`, subject: null, properties: {}, conditions: [] }],
        update: [],
        delete: [],
      }
    );

    // Erin picks up two more roles, and frank signs in with GitHub and Google as well: end-users
    // holds several of each, users-permissions one
    const erinKey = project.users.erin.id;
    const [primary, second, third] = [
      project.roles.authenticated.id,
      project.roles.editors.id,
      project.roles.editorsLower.id,
    ];

    await db().insert('eu_users_roles_lnk', [
      { user_id: erinKey, role_id: second, role_ord: 2 },
      { user_id: erinKey, role_id: third, role_ord: 3 },
    ]);
    await db().update(
      'eu_users_roles_lnk',
      { where: { user_id: erinKey, role_id: primary } },
      { role_ord: 1 }
    );

    for (const provider of ['github', 'google']) {
      await queryDb(ctx.server, 'plugin::end-users.account', 'create', {
        data: {
          providerId: provider,
          accountId: `frank-${provider}`,
          userId: project.users.frank.documentId,
        },
      });
    }

    await ctx.server.stop();
  });

  afterAll(stopAllServers);

  it('stops the start after rolling back and refuses the next start until the switch is reverted', async () => {
    expect(await migrateFails(ctx, { migration: { rollback: true } })).toMatch(
      /migration\.rollback/
    );
    expect(await migrateFails(ctx, { migration: { rollback: true } })).toMatch(
      /migration\.rollback/
    );

    expect(await storedRecord()).toMatchObject({
      status: 'rolled-back',
      rolledBackAt: expect.any(String),
    });
  });

  describe('on users-permissions again', () => {
    beforeAll(async () => {
      await usersPermissionsAgain(ctx);
    });

    it('signs alice in through users-permissions with the password she set after the migration', async () => {
      const res = await rq.post('/api/auth/local', {
        body: { identifier: 'alice@example.com', password: changedPassword },
      });

      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));
    });

    it('signs alice in with the username spelling she signed up with', async () => {
      const res = await rq.post('/api/auth/local', {
        body: { identifier: 'Alice', password: changedPassword },
      });

      expect(res.status).toBe(200);
    });

    it('brings back every user, the new one included, with their custom data', async () => {
      const { project } = ctx;
      const populate = ['role', 'seo', 'avatar', 'organization', 'favorites'];

      // The seeded users and the one who signed up after the cutover
      expect(await db().count('up_users')).toBe(Object.keys(project.users).length + 1);

      const alice = (await documents(ctx.server, UP_USER, 'findOne', {
        documentId: project.users.alice.documentId,
        populate,
      })) as Row;

      expect(alice).toMatchObject({ company: 'Acme 2', seo: { metaTitle: 'Alice' } });
      expect(alice.avatar.id).toBe(project.ids.file);
      expect(alice.organization.name).toBe('Acme');
      expect(alice.favorites).toHaveLength(2);
      expect(alice.role.type).toBe('authenticated');

      const memo = (await queryDb(ctx.server, MEMO, 'findOne', {
        where: { id: project.ids.memo },
        populate: ['author'],
      })) as Row;

      expect(memo.author.id).toBe(project.users.alice.id);

      const [gina] = (await documents(ctx.server, UP_USER, 'findMany', {
        filters: { email: 'gina@example.com' },
        populate: ['role'],
      })) as Row[];
      const stored = await db().first({ table: 'up_users', where: { id: gina.id } });

      expect(gina).toMatchObject({ company: 'Gina Co', provider: 'local' });
      expect(gina.role.type).toBe('authenticated');
      expect(stored?.password).toEqual(expect.stringMatching(/^\$2[aby]\$/));
    });

    it('takes a user with several roles back with the first, and one with linked providers back with the password', async () => {
      const { project } = ctx;
      const erinRoles = await db().rows({
        table: 'up_users_role_lnk',
        where: { user_id: project.users.erin.id },
      });

      expect(erinRoles.map((link) => link.role_id)).toEqual([project.roles.authenticated.id]);

      // One role each, so the link table holds one row per user
      expect(await db().count('up_users_role_lnk')).toBe(await db().count('up_users'));

      const frank = await db().first({ table: 'up_users', where: { id: project.users.frank.id } });

      expect(frank?.provider).toBe('local');
      expect(frank?.password).toEqual(expect.stringMatching(/^\$2[aby]\$/));
    });

    it('restores the role permissions as they were at the cutover', async () => {
      const actions = (
        (await queryDb(ctx.server, `${UP}.permission` as never, 'findMany', {
          where: { role: ctx.project.roles.editors.id },
        })) as Row[]
      ).map((permission) => permission.action);

      expect(actions).toEqual(expect.arrayContaining([`${MEMO}.update`, `${UP}.user.destroy`]));
      expect(actions).not.toContain(`${MEMO}.delete`);
    });

    it('gives the Editor admin role its users-permissions actions back', async () => {
      const editor = (await queryDb(ctx.server, 'admin::role', 'findOne', {
        where: { code: 'strapi-editor' },
      })) as Row;
      const rows = (await queryDb(ctx.server, 'admin::permission', 'findMany', {
        where: { role: editor.id },
      })) as Row[];
      const actions = rows.map((row) => row.action);
      const explorer = rows.find(
        (row) => row.action === 'plugin::content-manager.explorer.read' && row.subject === UP_USER
      );

      expect(actions).toEqual(expect.arrayContaining([`${UP}.roles.read`, `${UP}.providers.read`]));
      expect(actions.filter((action) => action.startsWith('plugin::end-users.'))).toEqual([]);
      expect(explorer?.properties.fields).toEqual(
        expect.arrayContaining(['username', 'email', 'company'])
      );
      expect(rows.filter((row) => row.subject === 'plugin::end-users.profile')).toEqual([]);
    });

    it('creates a new user through users-permissions', async () => {
      // The register route also sends the confirmation email, which this app has no provider for
      const created = await callService<Row>(
        ctx.server,
        { plugin: 'users-permissions', service: 'user' },
        'add',
        {
          username: 'hank',
          email: 'hank@example.com',
          provider: 'local',
          password: ginaPassword,
          confirmed: true,
          role: ctx.project.roles.authenticated.documentId,
        }
      );

      expect(created.id).toEqual(expect.any(Number));

      const res = await rq.post('/api/auth/local', {
        body: { identifier: 'hank', password: ginaPassword },
      });

      expect(res.status).toBe(200);
    });
  });

  it('starts in check mode again once the rollback is done', async () => {
    await checkMode(ctx);

    expect(await contentTypeUids(ctx.server, 'plugin::end-users')).toEqual([]);
  });

  it('migrates again as a second attempt', async () => {
    await migrate(ctx);

    expect(await migrationRecord(ctx.server)).toMatchObject({ status: 'completed', attempt: 2 });

    const names = await db().pluck(
      {
        table: 'strapi_migrations_internal',
        whereLike: { name: 'end-users-from-users-permissions%' },
      },
      'name'
    );

    expect(names).toEqual(
      expect.arrayContaining([
        'end-users-from-users-permissions-1',
        'end-users-from-users-permissions-2',
      ])
    );

    await ctx.server.stop();
  });

  it('refuses to start after an interrupted rollback unless migration.rollback is set', async () => {
    await db().patchStore(RECORD_KEY, { rollbackStartedAt: new Date().toISOString() });

    expect(await migrateFails(ctx)).toMatch(
      /a rollback was interrupted; set migration\.rollback: true to finish it/
    );
  });

  it('finishes that rollback, and rolls back a migration that never reached its end', async () => {
    await db().patchStore(RECORD_KEY, {
      status: 'in-progress',
      completedSteps: ['pre-sync', 'users'],
    });

    expect(await migrateFails(ctx, { migration: { rollback: true } })).toMatch(/rolled back/);

    expect(await storedRecord()).toMatchObject({ status: 'rolled-back', rollbackStartedAt: null });
  });

  it('migrates a third attempt after that', async () => {
    await migrate(ctx);

    expect(await migrationRecord(ctx.server)).toMatchObject({ status: 'completed', attempt: 3 });

    await ctx.server.stop();
  });

  it('keeps the old data with compat off and no migration.cleanup, and rolls back once compat is on again', async () => {
    await migrate(ctx, { pluginConfig: { compat: { usersPermissions: false } } });

    const kept = await migrationRecord(ctx.server);
    const stagedPermissions = Object.entries(kept.staged).find(
      ([, from]) => from === 'up_permissions'
    )?.[0] as string;

    expect(kept).toMatchObject({ status: 'completed', cleanedUpAt: null });
    expect(await db().hasTable(stagedPermissions)).toBe(true);
    // Columns the cleanup drops
    expect(await db().hasColumn('eu_users', 'password')).toBe(true);
    expect(await db().hasColumn('eu_users', 'provider')).toBe(true);

    // Erin changes her password while the mode is off: only her password account learns of it,
    // and the user row keeps the old hash
    const { erin, frank } = ctx.project.users;
    const erinIn = await rq.post('/api/auth/sign-in/email', {
      headers: { Origin: ORIGIN },
      body: { email: erin.email, password: TEST_PASSWORD },
    });

    expect(erinIn.body).toMatchObject({ user: { email: erin.email } });

    const changed = await rq.post('/api/auth/change-password', {
      headers: { ...bearer(erinIn.headers.get('set-auth-token') as string), Origin: ORIGIN },
      body: { currentPassword: TEST_PASSWORD, newPassword: erinPassword },
    });

    expect(changed.status).toBe(200);

    await ctx.server.stop();

    // A rollback needs compat on: sign-ups and password changes made without it are not in the old tables
    expect(
      await migrateFails(ctx, {
        migration: { rollback: true },
        pluginConfig: { compat: { usersPermissions: false } },
      })
    ).toMatch(/compat\.usersPermissions/);

    expect(await migrateFails(ctx, { migration: { rollback: true } })).toMatch(/rolled back/);
    expect(await storedRecord()).toMatchObject({ status: 'rolled-back' });

    // The old hash of the password erin replaced is not brought back, so it cannot be used again,
    // and a user who changed nothing signs in as before
    expect(
      (await db().first({ table: 'up_users', where: { email: erin.email } }))?.password
    ).toBeNull();
    expect(
      (await db().first({ table: 'up_users', where: { email: frank.email } }))?.password
    ).toEqual(expect.any(String));

    await usersPermissionsAgain(ctx);

    for (const password of [TEST_PASSWORD, erinPassword]) {
      const res = await rq.post('/api/auth/local', {
        body: { identifier: erin.email, password },
      });

      expect(res.status).toBe(400);
    }

    expect(
      (
        await rq.post('/api/auth/local', {
          body: { identifier: frank.email, password: TEST_PASSWORD },
        })
      ).status
    ).toBe(200);

    // Back to a completed migration for the next test
    await migrate(ctx);
    expect(await migrationRecord(ctx.server)).toMatchObject({ status: 'completed' });

    await ctx.server.stop();
  });

  it('refuses to start with compat off once migration.fromUsersPermissions is removed, and keeps the old columns', async () => {
    const message = await migrateFails(ctx, {
      migration: { fromUsersPermissions: undefined },
      pluginConfig: { compat: { usersPermissions: false } },
    });

    // The way out is the setting again, or deleting the data on purpose
    expect(message).toMatch(/migration\.fromUsersPermissions: true/);
    expect(message).toMatch(/migration\.cleanup: true/);

    for (const column of ['password', 'provider', 'confirmed', 'blocked', 'confirmation_token']) {
      expect(await db().hasColumn('eu_users', column)).toBe(true);
    }

    expect(await storedRecord()).toMatchObject({ cleanedUpAt: null });
  });

  it('cleans up on the first start with compat off and migration.cleanup set, with or without migration.fromUsersPermissions, and refuses a rollback after it', async () => {
    // The setting is still removed: migration.cleanup is the way out of the refusal above
    await migrate(ctx, {
      migration: { fromUsersPermissions: undefined, cleanup: true },
      pluginConfig: { compat: { usersPermissions: false } },
    });

    const record = await migrationRecord(ctx.server);
    const staged = Object.entries(record.staged);
    const stagedOf = (original: string) =>
      staged.find(([, from]) => from === original)?.[0] as string;

    expect(record).toMatchObject({ cleanedUpAt: expect.any(String) });

    const state = {
      permissions: await db().hasTable(stagedOf('up_permissions')),
      links: await db().hasTable(stagedOf('up_permissions_role_lnk')),
      favorites: await db().hasTable(stagedOf('up_users_favorites_lnk')),
      password: await db().hasColumn('eu_users', 'password'),
      company: await db().hasColumn('eu_users', 'company'),
      userOrder: await db().hasColumn('eu_users_roles_lnk', 'user_ord'),
    };

    expect(state).toEqual({
      permissions: false,
      links: false,
      favorites: true,
      password: false,
      company: false,
      userOrder: false,
    });

    await ctx.server.stop();
    expect(await migrateFails(ctx, { migration: { rollback: true } })).toMatch(/backup/);
  });
});
