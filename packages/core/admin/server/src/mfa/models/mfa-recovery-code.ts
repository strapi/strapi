import { createdAtAttribute, userForeignKey, userIdAttribute, type MfaModel } from './shared';

export const RECOVERY_CODE_UID = 'admin::mfa-recovery-code';

const tableName = 'strapi_admin_mfa_recovery_codes';

/** Single-use recovery codes, bcrypt-hashed. One row per code so spending one is a row update. */
export const mfaRecoveryCode: MfaModel = {
  uid: RECOVERY_CODE_UID,
  tableName,
  singularName: 'mfa-recovery-code',
  attributes: {
    id: { type: 'increments' },
    userId: userIdAttribute(),
    codeHash: { type: 'string', column: { notNullable: true } },
    usedAt: { type: 'datetime' },
    createdAt: createdAtAttribute(),
  },
  indexes: [
    // A recovery attempt loads the user's unused codes; issuing deletes the whole set by user
    { name: `${tableName}_user_id_index`, columns: ['user_id'], type: null },
  ],
  foreignKeys: [userForeignKey(tableName)],
};
