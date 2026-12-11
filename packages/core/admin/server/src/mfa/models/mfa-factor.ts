import { createdAtAttribute, userForeignKey, userIdAttribute, type MfaModel } from './shared';

export const FACTOR_UID = 'admin::mfa-factor';

const tableName = 'strapi_admin_mfa_factors';

/**
 * One row per second factor: the TOTP authenticator and each passkey. A user has at most one
 * active and one pending TOTP row (the services keep it so inside a transaction); `pending` is an
 * enrolment or authenticator replacement that has not been confirmed with a code yet.
 */
export const mfaFactor: MfaModel = {
  uid: FACTOR_UID,
  tableName,
  singularName: 'mfa-factor',
  attributes: {
    id: { type: 'increments' },
    userId: userIdAttribute(),
    type: { type: 'enumeration', enum: ['totp', 'passkey'], column: { notNullable: true } },
    status: { type: 'enumeration', enum: ['pending', 'active'], column: { notNullable: true } },
    // The passkey's label; there is no rename route, so it is written once
    name: { type: 'string' },
    // TOTP: the encrypted base32 secret
    secret: { type: 'text' },
    // TOTP replay guard: the newest time step spent. `biginteger` reads back as a string.
    lastUsedStep: { type: 'biginteger' },
    // Passkey: unique across the table, not per user, so "this credential already belongs to
    // somebody" is a constraint. `column.unique` is what creates the index; the attribute-level
    // `unique` is only checked by the document service, which `db.query()` never runs. TOTP rows
    // leave it null, which a unique index allows on every dialect.
    credentialId: { type: 'string', column: { unique: true } },
    // Base64URL of the COSE key. `text`: an RSA-2048 key is ~374 characters.
    publicKey: { type: 'text' },
    // A WebAuthn signature counter is a uint32, which overflows a signed `integer`
    counter: { type: 'biginteger', default: 0 },
    // Comma-joined transport hints, split back to an array wherever the library is called
    transports: { type: 'string' },
    aaguid: { type: 'string' },
    deviceType: { type: 'enumeration', enum: ['singleDevice', 'multiDevice'] },
    backupEligible: { type: 'boolean' },
    backedUp: { type: 'boolean' },
    createdAt: createdAtAttribute(),
    activatedAt: { type: 'datetime' },
    lastUsedAt: { type: 'datetime' },
  },
  indexes: [
    {
      name: `${tableName}_user_type_status_index`,
      columns: ['user_id', 'type', 'status'],
      type: null,
    },
  ],
  foreignKeys: [userForeignKey(tableName)],
};
