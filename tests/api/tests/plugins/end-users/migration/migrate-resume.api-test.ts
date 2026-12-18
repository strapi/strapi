/**
 * The data move when an earlier start left work behind: a start that stopped after the renames,
 * and end-users that ran beside Users & Permissions first. The start control is in
 * `migrate-start.api-test.ts`, the cases after the schema sync in `migrate-schema-sync.api-test.ts`
 * and the starts that stop part way in `migrate-stops-*.api-test.ts`.
 *
 * One app serves the file. Each group starts from a seed made again on the same app
 * (`reseedUsersPermissionsProject`), and each boot is a restart with the files the case needs.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { checkMode, dbOf, migrate, migrationRecord, migrationReport } from '../utils/migration-app';
import { RECORD_KEY } from '../utils/migrate-kit';
import {
  reseedUsersPermissionsProject,
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

let ctx: UsersPermissionsProjectApp;

const db = () => dbOf(ctx);
const project = () => ctx.project;

beforeAll(async () => {
  ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-migrate-resume' });
});

afterAll(stopAllServers);

describe('migration from users-permissions: a start that stopped after the renames', () => {
  beforeAll(async () => {
    // The start stopped: no server runs, and the tables are as it left them
    await ctx.server.stop();
    await db().renameTable('up_users', 'eu_users');
    await db().renameTable('up_roles', 'eu_roles');
    await db().renameTable('up_users_role_lnk', 'eu_users_roles_lnk');
    await db().insertStore(RECORD_KEY, {
      status: 'in-progress',
      cutoverAt: null,
      attempt: 1,
      startedAt: new Date().toISOString(),
      completedAt: null,
      rolledBackAt: null,
      cleanedUpAt: null,
      completedSteps: [],
      staged: {},
      carried: { defaultRoleDocumentId: null, copied: [], columns: [] },
      rollbackStartedAt: null,
      claim: null,
    });

    await migrate(ctx);
  });

  it('finishes on the next start when a start stopped after the renames', async () => {
    const { alice, aliceDuplicate } = project().users;
    const row = await db().first({ table: 'eu_users', where: { id: alice.id } });
    const record = await migrationRecord(ctx.server);

    expect(row).toMatchObject({
      document_id: alice.documentId,
      email: 'alice@example.com',
      username: 'alice',
      display_username: 'Alice',
    });
    expect(record.completedSteps).toContain('pre-sync');
    expect(Object.values(record.staged)).toContain('up_users_favorites_lnk');
    expect(
      await db().first({ table: 'eu_users', where: { id: aliceDuplicate.id }, select: ['email'] })
    ).toEqual({ email: `alice+dup${aliceDuplicate.id}@users.invalid` });
  });
});

describe('migration from users-permissions: end-users ran beside it first', () => {
  beforeAll(async () => {
    await reseedUsersPermissionsProject(ctx);

    // Both plugins on, nothing asked for: end-users makes its own, empty, tables
    await checkMode(ctx, false);
    await ctx.server.stop();

    const empty = { users: await db().count('eu_users'), kept: await db().count('up_users') };

    expect(empty.users).toBe(0);
    expect(empty.kept).toBeGreaterThan(0);

    // A table of the project's own whose name starts with the plugin's prefix
    await db().createTable('eu_countries', { id: 'integer', name: 'string' });
    await db().insert('eu_countries', [{ id: 1, name: 'Norway' }]);

    await migrate(ctx);
  });

  it('leaves a project table that only starts with the plugin prefix, rows and all', async () => {
    expect(await db().rows({ table: 'eu_countries', select: ['id', 'name'] })).toEqual([
      { id: 1, name: 'Norway' },
    ]);
  });

  it('migrates over the empty end-users tables without losing a user, a role or the memo author', async () => {
    const users = await db().rows({ table: 'eu_users', select: ['id', 'document_id'] });
    const fixtures = Object.values(project().users);

    expect(users).toHaveLength(fixtures.length);

    for (const user of fixtures) {
      expect(users).toContainEqual({ id: user.id, document_id: user.documentId });
    }

    const roles = await db().rows({ table: 'eu_roles', select: ['id', 'document_id'] });

    for (const role of Object.values(project().roles)) {
      expect(roles).toContainEqual({ id: role.id, document_id: role.documentId });
    }

    const author = await db().first({
      table: 'memos_author_lnk',
      where: { memo_id: project().ids.memo },
    });

    expect(author?.user_id).toBe(project().users.alice.id);
  });

  it('says in the report that the end-users roles from before were replaced', async () => {
    const report = (await migrationReport(ctx.server)) as {
      items: Array<{ id: string; severity: string }>;
    };

    expect(report.items).toContainEqual(
      expect.objectContaining({ id: 'compat-note:end-users-tables-replaced', severity: 'info' })
    );
  });
});
