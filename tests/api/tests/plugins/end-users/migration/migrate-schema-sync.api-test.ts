/**
 * The data move after the schema sync: what the profiles, accounts, roles and permissions hold,
 * and that every step runs again with the same counts. The start control and the first boots are
 * in `migrate-start.api-test.ts`, the starts that stop part way in `migrate-stops-*.api-test.ts`.
 *
 * One app serves the file, started from the project it was set up with.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import {
  callService,
  dbOf,
  migrate,
  migrationRecord,
  migrationReport,
  storeSet,
  type ReportItem,
} from '../utils/migration-app';
import {
  setupUsersPermissionsProject,
  type FixtureUser,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

let ctx: UsersPermissionsProjectApp;

const db = () => dbOf(ctx);
const project = () => ctx.project;

beforeAll(async () => {
  ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-migrate-schema-sync' });
});

afterAll(stopAllServers);

describe('migration from users-permissions: after the schema sync', () => {
  const fixtures = () => Object.values(project().users);
  const withPassword = () => fixtures().filter((user) => user.password !== null);

  const permissionsOf = (documentId: string) =>
    callService<
      Array<{
        action: string;
        subject: string | null;
        properties: { fields?: string[] | null };
        conditions: Array<{ name: string }>;
      }>
    >(ctx.server, { plugin: 'end-users', service: 'permission' }, 'findForRoles', [documentId]);

  const counts = async () => ({
    profiles: await db().count('eu_profiles'),
    accounts: await db().count('eu_accounts'),
    permissions: await db().count('eu_permissions'),
  });

  beforeAll(async () => {
    await migrate(ctx);
  });

  it('gives every user one profile with the same id and the custom values', async () => {
    const profiles = await db().rows({
      table: 'eu_profiles',
      select: ['id', 'company', 'tags'],
    });
    const { alice } = project().users;

    expect(profiles).toHaveLength(fixtures().length);
    expect(profiles).toContainEqual(expect.objectContaining({ id: alice.id, company: 'Acme' }));

    // A JSON array moves as it is stored
    const aliceRow = profiles.find((profile) => profile.id === alice.id);

    expect(typeof aliceRow?.tags === 'string' ? JSON.parse(aliceRow.tags) : aliceRow?.tags).toEqual(
      ['vip', 'beta']
    );

    // Each profile has its own document id, not the user's
    const documents = await db().pluck<string>({ table: 'eu_profiles' }, 'document_id');
    const userDocuments = await db().pluck<string>({ table: 'eu_users' }, 'document_id');

    expect(new Set(documents).size).toBe(documents.length);
    expect(documents.filter((id) => userDocuments.includes(id))).toEqual([]);

    for (const user of fixtures()) {
      expect(profiles.map((profile) => profile.id)).toContain(user.id);
    }

    const links = await db().rows({ table: 'eu_profiles_user_lnk' });

    expect(links).toHaveLength(fixtures().length);
    expect(links.every((link) => link.profile_id === link.user_id)).toBe(true);

    const component = await db().first({
      table: 'eu_profiles_cmps',
      where: { entity_id: alice.id, field: 'seo' },
    });
    const seo = await db().first({
      table: 'components_shared_seos',
      where: { id: component?.cmp_id },
    });

    expect(seo?.meta_title).toBe('Alice');

    const organization = await db().first({
      table: 'eu_profiles_organization_lnk',
      where: { profile_id: alice.id },
    });

    expect(organization?.organization_id).toBe(project().ids.organization);

    const avatar = await db().rows({
      table: 'files_related_mph',
      where: { related_id: alice.id, field: 'avatar', related_type: 'plugin::end-users.profile' },
    });

    expect(avatar.map((row) => row.file_id)).toEqual([project().ids.file]);

    // Copied, so the staged copies are gone; the one the profile does not declare is kept
    const record = await migrationRecord(ctx.server);
    const left = await db().tables('eu_stg_');

    // Enterprise adds the review workflow's two links to the user, so these are included, not all
    const copied = record.carried.copied.map((name) => record.staged[name]);

    expect(copied).toEqual(expect.arrayContaining(['up_users_organization_lnk', 'up_users_cmps']));
    expect(copied).not.toContain('up_users_favorites_lnk');
    expect(left.filter((name) => record.carried.copied.includes(name))).toEqual([]);
    expect(left).toHaveLength(Object.keys(record.staged).length - copied.length);
    expect(Object.values(record.staged)).toContain('up_users_favorites_lnk');
  });

  it('keeps the memo author pointing at the same user', async () => {
    const author = await db().first({
      table: 'memos_author_lnk',
      where: { memo_id: project().ids.memo },
    });

    expect(author?.user_id).toBe(project().users.alice.id);
  });

  it('lists the staged table the profile does not declare', async () => {
    const report = (await migrationReport(ctx.server)) as { items: ReportItem[] };
    const items = report.items.filter((item) => item.kind === 'staged-undeclared');

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ refs: ['up_users_favorites_lnk'], count: 2 });
  });

  it('creates a credential account for each local user and none for the provider user', async () => {
    const accounts = await db().rows({
      table: 'eu_accounts',
      where: { provider_id: 'credential' },
      select: ['account_id', 'user_id', 'password'],
    });

    expect(accounts).toHaveLength(withPassword().length);

    for (const user of withPassword()) {
      const account = accounts.find((row) => row.user_id === user.documentId);

      expect(account?.account_id).toBe(user.documentId);
      expect(account?.password).toEqual(expect.stringMatching(/^\$2[aby]\$/));
    }

    expect(accounts.map((row) => row.user_id)).not.toContain(project().users.carol.documentId);
  });

  it('carries confirmed and blocked, and names users after their old username', async () => {
    const row = (key: FixtureUser) =>
      db().first({ table: 'eu_users', where: { id: project().users[key].id } });

    expect((await row('bob'))?.email_verified).toBeFalsy();
    expect((await row('alice'))?.email_verified).toBeTruthy();
    expect((await row('carol'))?.email_verified).toBeTruthy();
    expect((await row('dave'))?.banned).toBeTruthy();
    expect((await row('alice'))?.banned).toBeFalsy();
    expect((await row('alice'))?.name).toBe('Alice');
  });

  it('rebuilds role permissions with the fixes', async () => {
    const authenticated = await permissionsOf(project().roles.authenticated.documentId);
    const actions = authenticated.map((permission) => permission.action);
    const update = authenticated.find(
      (permission) => permission.action === 'plugin::end-users.user.update'
    );

    expect(actions).toContain('plugin::end-users.me.find');
    expect(update?.conditions.map((condition) => condition.name)).toEqual([
      'plugin::end-users.is-self',
    ]);
    expect(actions.filter((action) => action === 'api::memo.memo.find')).toHaveLength(1);
    expect(actions).toEqual(
      expect.arrayContaining([
        'plugin::end-users.profile.find',
        'plugin::end-users.profile.findOne',
        'plugin::end-users.profile.update',
      ])
    );
    expect(actions.filter((action) => action.startsWith('plugin::users-permissions.'))).toEqual([]);

    const editors = await permissionsOf(project().roles.editors.documentId);
    const destroy = editors.find(
      (permission) => permission.action === 'plugin::end-users.user.delete'
    );

    expect(destroy?.conditions.map((condition) => condition.name)).toEqual([
      'plugin::end-users.is-self',
    ]);
    expect(editors.map((permission) => permission.action)).toContain('api::memo.memo.update');

    const roles = await db().rows({ table: 'eu_roles', select: ['id', 'type'] });

    expect(roles.find((role) => role.id === project().roles.editors.id)?.type).toBe('custom');
    expect(roles.find((role) => role.id === project().roles.authenticated.id)?.type).toBe(
      'authenticated'
    );
  });

  it('records the steps', async () => {
    const record = await migrationRecord(ctx.server);

    expect(record.completedSteps).toEqual(
      expect.arrayContaining(['pre-sync', 'users', 'roles', 'permissions', 'profiles', 'accounts'])
    );
    expect(record.carried.copied.map((name) => record.staged[name])).toEqual(
      expect.arrayContaining(['up_users_organization_lnk', 'up_users_cmps'])
    );
    expect(record.carried.columns).toEqual(expect.arrayContaining(['company', 'tags']));
    expect(record.carried.defaultRoleDocumentId).toBe(project().roles.authenticated.documentId);
  });

  it('runs every step again with the same counts', async () => {
    const before = await counts();

    // As a start that stopped after the pre-sync leaves it
    await storeSet(ctx.server, 'migration', {
      ...(await migrationRecord(ctx.server)),
      status: 'in-progress',
      completedSteps: ['pre-sync'],
    });
    await migrate(ctx);

    expect(await counts()).toEqual(before);
    expect((await migrationRecord(ctx.server)).completedSteps).toContain('accounts');
  });
});
