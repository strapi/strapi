import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  createRole,
  createUser,
  MFA_MODEL,
  resetSharedMfaState,
  runMfaAction,
  setupMfaApp,
} from './utils/mfa';

const USER_TABLES = [
  'strapi_admin_mfa_factors',
  'strapi_admin_mfa_user_states',
  'strapi_admin_mfa_recovery_codes',
  'strapi_admin_mfa_challenges',
  'strapi_admin_mfa_events',
  'strapi_admin_mfa_trusted_devices',
  'strapi_admin_mfa_step_ups',
];

/**
 * The two-factor data lives in internal models whose rows reference `admin_users` (and, for role
 * requirements, `admin_roles`) with cascading foreign keys. The cascade is what removes a user's
 * rows when the user goes while the future flag is off and the `admin::user` lifecycles are not
 * subscribed, so it is checked against the real schema here, with the lifecycles bypassed.
 *
 * The schema is what this file tests, so it reads it through the schema inspector and deletes
 * rows straight from their tables, in the server (`server/admin-mfa.js`).
 */
describe('Admin MFA internal models', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await setupMfaApp({ name: 'admin-mfa-models' });
    await resetSharedMfaState(ctx.server);
  });

  afterAll(stopAllServers);

  test('the user and role tables carry no two-factor column', async () => {
    for (const table of ['admin_users', 'admin_roles']) {
      const columns = await runMfaAction<string[]>(ctx.server, 'columns', { table });
      expect(columns).toContain('id');
      expect(columns.filter((name) => name.startsWith('mfa_'))).toEqual([]);
    }
  });

  test.each(USER_TABLES)(
    '%s references admin_users with a cascading foreign key',
    async (table) => {
      const foreignKeys = await runMfaAction(ctx.server, 'foreignKeys', { table });

      expect(foreignKeys).toContainEqual(
        expect.objectContaining({
          columns: ['user_id'],
          referencedTable: 'admin_users',
          referencedColumns: ['id'],
          onDelete: 'CASCADE',
        })
      );
    }
  );

  test('role requirements reference admin_roles with a cascading foreign key', async () => {
    const foreignKeys = await runMfaAction(ctx.server, 'foreignKeys', {
      table: 'strapi_admin_mfa_role_requirements',
    });

    expect(foreignKeys).toContainEqual(
      expect.objectContaining({
        columns: ['role_id'],
        referencedTable: 'admin_roles',
        onDelete: 'CASCADE',
      })
    );
  });

  test("deleting a user row removes the user's two-factor rows, without any lifecycle", async () => {
    await createRole(ctx.server, 'mfa-models-editor');
    const user = await createUser(ctx.server, 'mfa-models@strapi.io', 'Password123', [
      'mfa-models-editor',
    ]);
    const userId = Number(user.id);
    const create = (uid: (typeof MFA_MODEL)[keyof typeof MFA_MODEL], data: object) =>
      queryDb(ctx.server, uid, 'create', { data });

    await create(MFA_MODEL.factor, {
      userId,
      type: 'totp',
      status: 'active',
      secret: 'enc:x',
      activatedAt: new Date(),
    });
    await create(MFA_MODEL.userState, { userId, graceUntil: new Date() });
    await create(MFA_MODEL.recoveryCode, { userId, codeHash: 'h' });
    await create(MFA_MODEL.challenge, {
      userId,
      token: 'mfa-models-token',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await create(MFA_MODEL.event, { userId, type: 'enabled', metadata: {} });
    await create(MFA_MODEL.trustedDevice, {
      userId,
      tokenHash: 'mfa-models-trust',
      passwordBinding: 'b',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await create(MFA_MODEL.stepUp, {
      userId,
      tokenHash: 'mfa-models-step-up',
      familyId: 'family',
      action: 'mfa.disable',
      method: 'totp',
      expiresAt: new Date(Date.now() + 60_000),
    });

    const uids = [
      MFA_MODEL.factor,
      MFA_MODEL.userState,
      MFA_MODEL.recoveryCode,
      MFA_MODEL.challenge,
      MFA_MODEL.event,
      MFA_MODEL.trustedDevice,
      MFA_MODEL.stepUp,
    ];
    // Each row is there before the delete, so the zeros below come from the cascade
    expect(await runMfaAction(ctx.server, 'countUserRows', { uids, userId })).toEqual(
      Object.fromEntries(uids.map((uid) => [uid, 1]))
    );

    // Straight to the table: no `admin::user` lifecycle runs, as with the flag off
    await runMfaAction(ctx.server, 'deleteRawRow', { table: 'admin_users', id: userId });

    expect(await runMfaAction(ctx.server, 'countUserRows', { uids, userId })).toEqual(
      Object.fromEntries(uids.map((uid) => [uid, 0]))
    );
  });

  test("deleting a role row removes the role's requirement", async () => {
    const role = await createRole(ctx.server, 'mfa-models-required');
    const roleId = Number(role.id);
    await queryDb(ctx.server, MFA_MODEL.roleRequirement, 'create', { data: { roleId } });
    expect(
      await queryDb(ctx.server, MFA_MODEL.roleRequirement, 'count', { where: { roleId } })
    ).toBe(1);

    await runMfaAction(ctx.server, 'deleteRawRow', { table: 'admin_roles', id: roleId });

    expect(
      await queryDb(ctx.server, MFA_MODEL.roleRequirement, 'count', { where: { roleId } })
    ).toBe(0);
  });
});
