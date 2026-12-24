import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { errors } from '@strapi/utils';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';
import { FUTURE_FLAG } from '../mfa/flag';
import { readPasskeySettings, readTrustedDeviceSettings } from '../mfa/settings';
import { createMfaAttempts } from './mfa-attempts';
import { createMfaChallenges } from './mfa-challenges';
import { createMfaContext } from './mfa-context';
import { createMfaEnforcement } from './mfa-enforcement';
import { createMfaEvents } from './mfa-events';
import { createMfaFactors } from './mfa-factors';
import { createMfaMaintenance } from './mfa-maintenance';
import { createMfaNotices } from './mfa-notices';
import { createPasskeys, PASSKEYS_DISABLED, PASSKEY_NEEDS_ENROLMENT } from './mfa-passkeys';
import { createMfaProfile } from './mfa-profile';
import { createMfaRecoveryCodes } from './mfa-recovery-codes';
import { createMfaRemoval } from './mfa-removal';
import { createMfaRequirement } from './mfa-requirement';
import { createMfaSessions } from './mfa-sessions';
import { createStepUp } from './mfa-step-up';
import { createMfaTotp } from './mfa-totp';
import { createTrustedDevices } from './mfa-trusted-devices';
import type { MfaServiceDeps } from './mfa-types';

const { ValidationError } = errors;

export { FUTURE_FLAG };
export { MAX_EVENTS_PER_USER, RECENT_EVENTS_LIMIT } from './mfa-types';
export type {
  AdminUserRow,
  AttemptKind,
  AttemptReservation,
  ChallengeFactors,
  EnforceOutcome,
  MfaEventMetadata,
  MfaEventType,
  MfaServiceDeps,
  MfaUserStateRow,
  MfaUserSummary,
  OwnFactorRemoval,
  RemoveTotpResult,
  VerifyChallengeResult,
} from './mfa-types';

/**
 * The `admin::mfa` service: a thin facade over the two-factor modules, each owning one concern.
 * It builds them in dependency order and returns the one surface the controllers, the CLI, the
 * other admin services and the tests use.
 *
 *  - `mfa-context`: config, feature switch, model queries, the account state row
 *  - `mfa-sessions`: every admin session read and eviction, through the session manager
 *  - `mfa-notices`: hub events and change emails; `mfa-events`: the notice and history rows
 *  - `mfa-attempts`: the per-account attempt limit; `mfa-recovery-codes`
 *  - `mfa-factors`: which factors an account holds and can use
 *  - `mfa-requirement`: who the policy requires; `mfa-enforcement`: grace, lock, unlock
 *  - `mfa-totp`: the authenticator app; `mfa-challenges`: the login challenge and code checks
 *  - `mfa-removal`: every way a factor leaves an account
 *  - `mfa-profile`: `GET /mfa/me`; `mfa-maintenance`: boot housekeeping and the daily sweep
 *  - `mfa-trusted-devices`, `mfa-passkeys`, `mfa-step-up`: as before
 *
 * The two passkey registration functions are wrapped rather than re-exported, so their invariants
 * hold for any caller and not only `controllers/mfa.ts`.
 */
const createMfaService = (serviceDeps: MfaServiceDeps) => {
  const ctx = createMfaContext(serviceDeps);
  const { strapi, config } = ctx;

  const sessions = createMfaSessions(strapi);
  const notices = createMfaNotices(ctx);
  const { notify } = notices;
  const events = createMfaEvents(ctx, sessions);
  const { recordEvent } = events;
  const attempts = createMfaAttempts(ctx, { recordEvent, notify });
  const recovery = createMfaRecoveryCodes(ctx, { recordEvent, notify });

  // `settings` is injected rather than imported inside the module, so its tests can hand it any
  // policy without a store double.
  const trustedDevices = createTrustedDevices({
    strapi,
    settings: () => readTrustedDeviceSettings(strapi),
    recordEvent,
    notify,
  });

  const passkeys = createPasskeys({
    strapi,
    settings: () => readPasskeySettings(strapi),
    config,
    recordEvent,
    notify,
    isAccountThrottled: attempts.isAccountThrottled,
    reserveAttempt: attempts.reserveAttempt,
    ensureUserState: ctx.ensureState,
  });

  const factors = createMfaFactors(ctx, { passkeysConfigured: passkeys.passkeysConfigured });
  const requirement = createMfaRequirement(ctx, factors);
  const enforcement = createMfaEnforcement(ctx, {
    ...requirement,
    ...factors,
    recordEvent,
    notify,
    invalidateAllSessions: sessions.invalidateAllSessions,
  });

  const totp = createMfaTotp(ctx, {
    ...factors,
    ...attempts,
    ...recovery,
    clearEnforcementStamps: enforcement.clearEnforcementStamps,
    recordEvent,
    notify,
    evictOtherLogins: sessions.evictOtherLogins,
    clearTrustedDevices: trustedDevices.clearTrustedDevices,
    clearPasskeys: passkeys.clearPasskeys,
  });

  const challenges = createMfaChallenges(ctx, {
    ...factors,
    ...attempts,
    ...totp,
    ...recovery,
    recordEvent,
    passkeys,
  });

  const stepUp = createStepUp({
    strapi,
    isEnrolled: factors.isEnrolled,
    hasActiveTotp: factors.hasActiveTotp,
    countUnusedRecoveryCodes: recovery.countUnusedRecoveryCodes,
    countUsablePasskeys: (userId) => passkeys.countPasskeys(userId),
    passkeysUsable: () => factors.passkeysUsable(),
    assertFactor: challenges.assertFactor,
    assertPassword: challenges.assertPassword,
    verifyReauthAssertion: passkeys.verifyReauthAssertion,
    sessionFamily: sessions.sessionFamily,
    announce: notices.announce,
  });

  const removal = createMfaRemoval(ctx, {
    ...factors,
    recordEvent,
    notify,
    evictOtherLogins: sessions.evictOtherLogins,
    invalidateAllSessions: sessions.invalidateAllSessions,
    trustedDevices,
    passkeys,
  });

  const profile = createMfaProfile(ctx, {
    ...recovery,
    ...events,
    ...requirement,
    passkeysConfigured: passkeys.passkeysConfigured,
    describeStepUp: stepUp.describe,
  });

  const maintenance = createMfaMaintenance(ctx, {
    syncFeatureState: enforcement.syncFeatureState,
    stepUp,
    trustedDevices,
    passkeys,
  });

  /**
   * Duplicated from `controllers/mfa.ts` so the service is safe for any caller. The controller keeps
   * its copy for the ordering, which is what stops an attempt being spent on a doomed request.
   */
  const assertPasskeyRegistrationAllowed = async (userId: string): Promise<void> => {
    if (!(await readPasskeySettings(strapi)).enabled) {
      throw new ValidationError(PASSKEYS_DISABLED);
    }
    // Any active factor: a passkey is added to an enrolled account, never as its first factor. The
    // v1 profile starts every account with an authenticator app, and there is no passwordless flow.
    if (!(await factors.isEnrolled(userId))) {
      throw new ValidationError(PASSKEY_NEEDS_ENROLMENT);
    }
  };

  return {
    bootstrap: maintenance.bootstrap,
    isEnabled: ctx.isEnabled,
    canEncryptSecrets: ctx.canEncryptSecrets,
    config: ctx.config,
    isEnrolled: factors.isEnrolled,
    hasActiveTotp: factors.hasActiveTotp,
    hasUsableFactor: factors.hasUsableFactor,
    usableFactorUserIds: factors.usableFactorUserIds,
    challengeFactors: challenges.challengeFactors,
    countPasskeyOnlyUsers: factors.countPasskeyOnlyUsers,
    summariseUser: factors.summariseUser,
    summariseUsers: factors.summariseUsers,
    isExemptFromMfa: requirement.isExemptFromMfa,
    isMfaRequiredFor: requirement.isMfaRequiredFor,
    requiredForUsers: requirement.requiredForUsers,
    exemptRoleIds: requirement.exemptRoleIds,
    enforce: enforcement.enforce,
    isLocked: enforcement.isLocked,
    wouldRefuseSession: enforcement.wouldRefuseSession,
    clearGraceIfStale: enforcement.clearGraceIfStale,
    syncFeatureState: enforcement.syncFeatureState,
    unlock: enforcement.unlock,
    resetUser: removal.resetUser,
    purgeUser: removal.purgeUser,
    assertEnrolmentPossible: totp.assertEnrolmentPossible,
    beginEnrolment: totp.beginEnrolment,
    completeEnrolment: totp.completeEnrolment,
    verifyTotpForUser: totp.verifyTotpForUser,
    consumeTotpStep: totp.consumeTotpStep,
    issueRecoveryCodes: recovery.issueRecoveryCodes,
    consumeRecoveryCode: recovery.consumeRecoveryCode,
    countUnusedRecoveryCodes: recovery.countUnusedRecoveryCodes,
    recordEvent: events.recordEvent,
    notify: notices.notify,
    sendNotice: notices.sendNotice,
    settlePendingNotices: notices.settlePendingNotices,
    pruneEvents: events.pruneEvents,
    unseenEvents: events.unseenEvents,
    recentEvents: events.recentEvents,
    sessionFamily: sessions.sessionFamily,
    claimRequestEvents: events.claimRequestEvents,
    markEventsSeen: events.markEventsSeen,
    areCodesAcknowledged: events.areCodesAcknowledged,
    acknowledgeCodes: events.acknowledgeCodes,
    regenerateRecoveryCodes: recovery.regenerateRecoveryCodes,
    confirmEnrolment: totp.confirmEnrolment,
    describeAccount: profile.describeAccount,
    isAccountThrottled: attempts.isAccountThrottled,
    reserveAttempt: attempts.reserveAttempt,
    enforcementImpact: requirement.enforcementImpact,
    createChallenge: challenges.createChallenge,
    verifyChallenge: challenges.verifyChallenge,
    assertFactor: challenges.assertFactor,
    describeStepUp: stepUp.describe,
    issueStepUp: stepUp.issue,
    peekStepUp: stepUp.peek,
    consumeStepUp: stepUp.consume,
    sweepExpiredStepUps: stepUp.sweepExpiredStepUps,
    disable: removal.disable,
    removeTotp: removal.removeTotp,
    assertTotpRemovable: removal.assertTotpRemovable,
    isTotpLastFactor: removal.isTotpLastFactor,
    isPasskeyLastFactor: removal.isPasskeyLastFactor,
    sweepExpiredChallenges: maintenance.sweepExpiredChallenges,
    reconcileOrphanedRows: maintenance.reconcileOrphanedRows,
    trustDevice: trustedDevices.trustDevice,
    consumeTrustedDevice: trustedDevices.consumeTrustedDevice,
    listTrustedDevices: trustedDevices.listTrustedDevices,
    revokeTrustedDevice: trustedDevices.revokeTrustedDevice,
    revokeAllTrustedDevices: trustedDevices.revokeAllTrustedDevices,
    clearTrustedDevices: trustedDevices.clearTrustedDevices,
    clearAllTrustedDevices: trustedDevices.clearAllTrustedDevices,
    sweepExpiredTrustedDevices: trustedDevices.sweepExpiredTrustedDevices,
    trustedDeviceSettings: trustedDevices.trustedDeviceSettings,
    async passkeyRegistrationOptions(userId: string) {
      await assertPasskeyRegistrationAllowed(userId);
      return passkeys.passkeyRegistrationOptions(userId);
    },
    async registerPasskey(userId: string, name: string, registration: RegistrationResponseJSON) {
      await assertPasskeyRegistrationAllowed(userId);
      return passkeys.registerPasskey(userId, name, registration);
    },
    listPasskeys: passkeys.listPasskeys,
    countPasskeys: passkeys.countPasskeys,
    countStoredPasskeys: passkeys.countStoredPasskeys,
    countAllPasskeys: passkeys.countAllPasskeys,
    passkeysUsable: factors.passkeysUsable,
    deletePasskey: removal.deletePasskey,
    clearPasskeys: removal.clearPasskeys,
    authenticationOptions: passkeys.authenticationOptions,
    verifyAssertion: passkeys.verifyAssertion,
    async reauthenticationOptions(userId: string, familyId: string) {
      if (!(await factors.passkeysUsable()) || (await passkeys.countPasskeys(userId)) === 0) {
        throw new ValidationError('This account cannot confirm an action with a passkey', {
          code: MFA_ERROR_CODES.REAUTH_METHOD_NOT_ALLOWED,
        });
      }
      return passkeys.reauthenticationOptions(userId, familyId);
    },
    passkeySettings: passkeys.passkeySettings,
    passkeysConfigured: passkeys.passkeysConfigured,
    warnIfPasskeysMisconfigured: passkeys.warnIfPasskeysMisconfigured,
  };
};

export default createMfaService;
