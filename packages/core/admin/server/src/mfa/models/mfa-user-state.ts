import { createdAtAttribute, userForeignKey, userIdAttribute, type MfaModel } from './shared';

export const USER_STATE_UID = 'admin::mfa-user-state';

const tableName = 'strapi_admin_mfa_user_states';

/**
 * Per-user two-factor state that is not a factor: the enforcement stamps, the failed attempt
 * counter and the pending passkey registration ceremony. At most one row per user, created the first time something needs it.
 */
export const mfaUserState: MfaModel = {
  uid: USER_STATE_UID,
  tableName,
  singularName: 'mfa-user-state',
  attributes: {
    id: { type: 'increments' },
    userId: userIdAttribute({ unique: true }),
    // The WebAuthn user handle for this account's passkeys. Not read yet.
    webauthnUserHandle: { type: 'string', column: { unique: true } },
    // When an account the enforcement settings require locks if it stays unenrolled
    graceUntil: { type: 'datetime' },
    lockedAt: { type: 'datetime' },
    // The account's fixed-window failed attempt counter: see `reserveAttempt` in services/mfa.ts
    failedAttempts: { type: 'integer', default: 0 },
    failedAttemptsWindowStartedAt: { type: 'datetime' },
    // The one pending passkey registration; a new options call overwrites it
    passkeyRegistrationChallenge: { type: 'string' },
    passkeyRegistrationChallengeExpiresAt: { type: 'datetime' },
    createdAt: createdAtAttribute(),
    updatedAt: { type: 'datetime' },
  },
  foreignKeys: [userForeignKey(tableName)],
};
