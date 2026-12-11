import { mfaChallenge } from './mfa-challenge';
import { mfaEvent } from './mfa-event';
import { mfaFactor } from './mfa-factor';
import { mfaRecoveryCode } from './mfa-recovery-code';
import { mfaRoleRequirement } from './mfa-role-requirement';
import { mfaStepUp } from './mfa-step-up';
import { mfaTrustedDevice } from './mfa-trusted-device';
import { mfaUserState } from './mfa-user-state';

export { CHALLENGE_UID } from './mfa-challenge';
export { EVENT_UID } from './mfa-event';
export { FACTOR_UID } from './mfa-factor';
export { RECOVERY_CODE_UID } from './mfa-recovery-code';
export { ROLE_REQUIREMENT_UID } from './mfa-role-requirement';
export { STEP_UP_UID } from './mfa-step-up';
export { TRUSTED_DEVICE_UID } from './mfa-trusted-device';
export { USER_STATE_UID } from './mfa-user-state';
export type { MfaModel } from './shared';

/**
 * Internal models, not content types: they are never exposed through the Content Manager, the
 * Content-Type Builder or the content APIs, and they exist only while the future flag is on. The
 * `admin::` uids keep them in the data transfer's protected set, and the `strapi_admin_mfa_`
 * table prefix keeps them in `persistTablesWithPrefix`.
 */
export const MFA_MODELS = [
  mfaFactor,
  mfaUserState,
  mfaRoleRequirement,
  mfaRecoveryCode,
  mfaChallenge,
  mfaEvent,
  mfaTrustedDevice,
  mfaStepUp,
];

export const MFA_MODEL_UIDS: ReadonlySet<string> = new Set(MFA_MODELS.map((model) => model.uid));
