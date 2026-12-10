'use strict';

import { createStrapiInstance } from 'api-tests/strapi';
import { createUtils } from 'api-tests/utils';

import { resetSharedMfaState } from './utils/mfa-state';

jest.setTimeout(120_000);

const USER_TABLES = [
  'strapi_admin_mfa_factors',
  'strapi_admin_mfa_user_states',
  'strapi_admin_mfa_recovery_codes',
  'strapi_admin_mfa_challenges',
  'strapi_admin_mfa_events',
  'strapi_admin_mfa_trusted_devices',
];

/**
 * The two-factor data lives in internal models whose rows reference `admin_users` (and, for role
 * requirements, `admin_roles`) with cascading foreign keys. The cascade is what removes a user's
 * rows when the user goes while the future flag is off and the `admin::user` lifecycles are not
 * subscribed, so it is checked against the real schema here, with the lifecycles bypassed.
 */
describe('Admin MFA internal models', () => {
  let strapi: any;
  let utils: any;

  beforeAll(async () => {
    strapi = await createStrapiInstance({
      async register({ strapi: s }: { strapi: any }) {
        s.config.set('features.future.unstableAdminMfa', true);
      },
    });
    utils = createUtils(strapi);
    await resetSharedMfaState(strapi);
  });

  afterAll(async () => {
    await strapi.destroy();
  });

  test('the user and role tables carry no two-factor column', async () => {
    const { schemaInspector } = strapi.db.dialect;
    for (const table of ['admin_users', 'admin_roles']) {
      // eslint-disable-next-line no-await-in-loop
      const columns = (await schemaInspector.getColumns(table)).map(
        (column: { name: string }) => column.name
      );
      expect(columns.filter((name: string) => name.startsWith('mfa_'))).toEqual([]);
    }
  });

  test.each(USER_TABLES)(
    '%s references admin_users with a cascading foreign key',
    async (table) => {
      const foreignKeys = await strapi.db.dialect.schemaInspector.getForeignKeys(table);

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
    const foreignKeys = await strapi.db.dialect.schemaInspector.getForeignKeys(
      'strapi_admin_mfa_role_requirements'
    );

    expect(foreignKeys).toContainEqual(
      expect.objectContaining({
        columns: ['role_id'],
        referencedTable: 'admin_roles',
        onDelete: 'CASCADE',
      })
    );
  });

  test("deleting a user row removes the user's two-factor rows, without any lifecycle", async () => {
    const role = await utils.createRole({ name: 'mfa_models_editor', description: 'test' });
    const user = await utils.createUser({
      email: 'mfa-models@strapi.io',
      firstname: 'Mod',
      lastname: 'El',
      password: 'Password123',
      roles: [role.id],
    });
    const userId = Number(user.id);
    const query = (uid: string) => strapi.db.query(uid);

    await query('admin::mfa-factor').create({
      data: { userId, type: 'totp', status: 'active', secret: 'enc:x', activatedAt: new Date() },
    });
    await query('admin::mfa-user-state').create({ data: { userId, graceUntil: new Date() } });
    await query('admin::mfa-recovery-code').create({ data: { userId, codeHash: 'h' } });
    await query('admin::mfa-challenge').create({
      data: { userId, token: 'mfa-models-token', expiresAt: new Date(Date.now() + 60_000) },
    });
    await query('admin::mfa-event').create({ data: { userId, type: 'enabled', metadata: {} } });
    await query('admin::mfa-trusted-device').create({
      data: {
        userId,
        tokenHash: 'mfa-models-trust',
        passwordBinding: 'b',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    // Straight to the table: no `admin::user` lifecycle runs, as with the flag off
    await strapi.db.connection('admin_users').where({ id: userId }).del();

    for (const uid of [
      'admin::mfa-factor',
      'admin::mfa-user-state',
      'admin::mfa-recovery-code',
      'admin::mfa-challenge',
      'admin::mfa-event',
      'admin::mfa-trusted-device',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect({ uid, count: await query(uid).count({ where: { userId } }) }).toEqual({
        uid,
        count: 0,
      });
    }

    await utils.deleteRolesById([role.id]);
  });

  test("deleting a role row removes the role's requirement", async () => {
    const role = await utils.createRole({ name: 'mfa_models_required', description: 'test' });
    await strapi.db
      .query('admin::mfa-role-requirement')
      .create({ data: { roleId: Number(role.id) } });

    await strapi.db.connection('admin_roles').where({ id: role.id }).del();

    expect(
      await strapi.db
        .query('admin::mfa-role-requirement')
        .count({ where: { roleId: Number(role.id) } })
    ).toBe(0);
  });
});
