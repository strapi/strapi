import { createdAtAttribute, userForeignKey, userIdAttribute, type MfaModel } from './shared';

export const STEP_UP_UID = 'admin::mfa-step-up';

const tableName = 'strapi_admin_mfa_step_ups';

/**
 * Step-up tokens: proof that the user re-authenticated moments ago, for one action. A row is
 * created by `POST /mfa/reauth` and deleted by the one request it authorises, or by the expiry
 * sweep. Only the sha256 of the token is stored.
 */
export const mfaStepUp: MfaModel = {
  uid: STEP_UP_UID,
  tableName,
  singularName: 'mfa-step-up',
  attributes: {
    id: { type: 'increments' },
    // sha256 hex of the 32 random bytes the client holds. `column.unique` is what creates the index.
    tokenHash: { type: 'string', column: { unique: true, notNullable: true } },
    userId: userIdAttribute(),
    // The login family the token was issued to: a refresh rotates the session id, not the family
    familyId: { type: 'string', column: { notNullable: true } },
    // The `StepUpAction` it authorises, and nothing else
    action: { type: 'string', column: { notNullable: true } },
    // The user an action on another account targets; null for an action on the caller's own
    subjectId: { type: 'string' },
    // How the user re-authenticated, for the audit trail
    method: { type: 'string', column: { notNullable: true } },
    expiresAt: { type: 'datetime', column: { notNullable: true } },
    createdAt: createdAtAttribute(),
  },
  indexes: [
    { name: `${tableName}_user_id_index`, columns: ['user_id'], type: null },
    // The expiry sweep filters on nothing else
    { name: `${tableName}_expires_at_index`, columns: ['expires_at'], type: null },
  ],
  foreignKeys: [userForeignKey(tableName)],
};
