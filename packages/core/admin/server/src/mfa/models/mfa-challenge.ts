import { createdAtAttribute, userForeignKey, userIdAttribute, type MfaModel } from './shared';

export const CHALLENGE_UID = 'admin::mfa-challenge';

const tableName = 'strapi_admin_mfa_challenges';

/** Pending second-factor challenges. A row grants no access on its own. */
export const mfaChallenge: MfaModel = {
  uid: CHALLENGE_UID,
  tableName,
  singularName: 'mfa-challenge',
  attributes: {
    id: { type: 'increments' },
    // The sha256 of the challenge token, looked up by this alone on every second-factor login.
    // `column.unique` is what creates the index.
    token: { type: 'string', column: { unique: true, notNullable: true } },
    userId: userIdAttribute(),
    // Only `login` is written so far. A challenge of one purpose never satisfies the other.
    purpose: {
      type: 'enumeration',
      enum: ['login', 'reauth'],
      default: 'login',
      column: { notNullable: true },
    },
    // The login family a `reauth` challenge belongs to; null for `login`
    familyId: { type: 'string' },
    attempts: { type: 'integer', default: 0, column: { notNullable: true } },
    expiresAt: { type: 'datetime', column: { notNullable: true } },
    consumedAt: { type: 'datetime' },
    // The WebAuthn challenge of a login ceremony, set by the options route. Null for a TOTP login.
    webauthnChallenge: { type: 'string' },
    // A password reset of an enrolled account waiting on the second factor: the bcrypt hash of the
    // new password, committed by whichever login route consumes this row
    pendingPasswordHash: { type: 'string' },
    createdAt: createdAtAttribute(),
  },
  indexes: [
    { name: `${tableName}_user_id_index`, columns: ['user_id'], type: null },
    // The expiry sweep filters on nothing else
    { name: `${tableName}_expires_at_index`, columns: ['expires_at'], type: null },
  ],
  foreignKeys: [userForeignKey(tableName)],
};
