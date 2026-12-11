import { createdAtAttribute, type MfaModel } from './shared';

export const ROLE_REQUIREMENT_UID = 'admin::mfa-role-requirement';

const tableName = 'strapi_admin_mfa_role_requirements';

/**
 * The roles that require two-factor authentication while enforcement is `optional`. A model rather
 * than a list in the `security-settings` document: that document travels with a transfer's
 * configuration stage, and role ids do not match across instances.
 */
export const mfaRoleRequirement: MfaModel = {
  uid: ROLE_REQUIREMENT_UID,
  tableName,
  singularName: 'mfa-role-requirement',
  attributes: {
    id: { type: 'increments' },
    roleId: { type: 'integer', column: { unsigned: true, notNullable: true, unique: true } },
    createdAt: createdAtAttribute(),
  },
  foreignKeys: [
    {
      name: `${tableName}_role_fk`,
      columns: ['role_id'],
      referencedTable: 'admin_roles',
      referencedColumns: ['id'],
      onDelete: 'CASCADE',
    },
  ],
};
