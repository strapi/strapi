import { createdAtAttribute, userForeignKey, userIdAttribute, type MfaModel } from './shared';

export const TRUSTED_DEVICE_UID = 'admin::mfa-trusted-device';

const tableName = 'strapi_admin_mfa_trusted_devices';

/** Browsers allowed to skip the second factor until an absolute expiry. Grants nothing without
 * the password. */
export const mfaTrustedDevice: MfaModel = {
  uid: TRUSTED_DEVICE_UID,
  tableName,
  singularName: 'mfa-trusted-device',
  attributes: {
    id: { type: 'increments' },
    userId: userIdAttribute(),
    // sha256 hex of the 32 random bytes the browser holds in the trust cookie; the raw token is
    // never stored. Looked up by this alone, so `column.unique` makes "the row for this token" a
    // single answer and an index.
    tokenHash: { type: 'string', column: { unique: true, notNullable: true } },
    // The client's own deviceId at grant time: a label and correlation key, no security role
    deviceId: { type: 'string' },
    deviceName: { type: 'string' },
    // sha256 of the user's password hash when trust was granted. A trust is refused once the
    // password changes, even when that happened while nothing could revoke it.
    passwordBinding: { type: 'string' },
    // Absolute: createdAt + settings.days at grant. Never slides.
    expiresAt: { type: 'datetime', column: { notNullable: true } },
    lastUsedAt: { type: 'datetime' },
    createdAt: createdAtAttribute(),
  },
  indexes: [
    { name: `${tableName}_user_id_index`, columns: ['user_id'], type: null },
    // The expiry sweep filters on nothing else
    { name: `${tableName}_expires_at_index`, columns: ['expires_at'], type: null },
  ],
  foreignKeys: [userForeignKey(tableName)],
};
