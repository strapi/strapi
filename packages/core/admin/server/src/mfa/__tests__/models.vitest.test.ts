import { describe, test, expect } from 'vitest';

import { MFA_MODELS } from '../models';

type Attribute = { type: string; column?: Record<string, unknown> };

const byUid = Object.fromEntries(MFA_MODELS.map((model) => [model.uid, model]));

describe('two-factor internal models', () => {
  test('keep the admin:: uid prefix and the strapi_admin_mfa_ table prefix', () => {
    // The uid keeps them in the data transfer's protected set; the table prefix keeps them in
    // `persistTablesWithPrefix('strapi_admin_mfa')`
    for (const model of MFA_MODELS) {
      expect(model.uid).toMatch(/^admin::mfa-/);
      expect(model.tableName).toMatch(/^strapi_admin_mfa_/);
    }
  });

  test('are the expected set', () => {
    expect(Object.keys(byUid).sort()).toEqual([
      'admin::mfa-challenge',
      'admin::mfa-event',
      'admin::mfa-factor',
      'admin::mfa-recovery-code',
      'admin::mfa-role-requirement',
      'admin::mfa-step-up',
      'admin::mfa-trusted-device',
      'admin::mfa-user-state',
    ]);
  });

  test.each(MFA_MODELS.filter((model) => 'userId' in model.attributes).map((m) => [m.uid, m]))(
    '%s references admin_users with an unsigned integer user id and a cascading foreign key',
    (_, model) => {
      const userId = model.attributes.userId as Attribute;
      expect(userId).toMatchObject({
        type: 'integer',
        column: { unsigned: true, notNullable: true },
      });
      expect(model.foreignKeys).toContainEqual({
        name: `${model.tableName}_user_fk`,
        columns: ['user_id'],
        referencedTable: 'admin_users',
        referencedColumns: ['id'],
        onDelete: 'CASCADE',
      });
    }
  );

  test('role requirements reference admin_roles and cascade', () => {
    const model = byUid['admin::mfa-role-requirement'];
    expect(model.attributes.roleId).toMatchObject({
      type: 'integer',
      column: { unsigned: true, notNullable: true, unique: true },
    });
    expect(model.foreignKeys).toContainEqual(
      expect.objectContaining({
        columns: ['role_id'],
        referencedTable: 'admin_roles',
        onDelete: 'CASCADE',
      })
    );
  });

  test.each([
    ['admin::mfa-factor', 'credentialId'],
    ['admin::mfa-challenge', 'token'],
    ['admin::mfa-trusted-device', 'tokenHash'],
    ['admin::mfa-step-up', 'tokenHash'],
    ['admin::mfa-user-state', 'userId'],
    ['admin::mfa-user-state', 'webauthnUserHandle'],
  ])('%s.%s is unique at the column, which is what creates the index', (uid, name) => {
    const attribute = byUid[uid].attributes[name] as Attribute;
    expect(attribute.column).toMatchObject({ unique: true });
  });

  test('every model ordering or filtering on createdAt declares it with a default', () => {
    for (const model of MFA_MODELS) {
      const createdAt = model.attributes.createdAt as Attribute & { default?: () => Date };
      expect(createdAt).toMatchObject({ type: 'datetime' });
      expect(createdAt.default?.()).toBeInstanceOf(Date);
    }
  });

  test('trusted devices carry the password binding', () => {
    expect(byUid['admin::mfa-trusted-device'].attributes.passwordBinding).toMatchObject({
      type: 'string',
    });
  });
});
