import crypto from 'node:crypto';
import { errors } from '@strapi/utils';
import { normaliseRecoveryCode } from '../utils/totp';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';
import { sha256Hex } from '../utils/hash';
import { CHALLENGE_UID } from '../mfa/models';
import type { MfaContext } from './mfa-context';
import type { MfaAttempts } from './mfa-attempts';
import type { MfaEvents } from './mfa-events';
import type { MfaFactors } from './mfa-factors';
import type { MfaRecoveryCodes } from './mfa-recovery-codes';
import type { MfaTotp } from './mfa-totp';
import {
  MAX_TOTP_CODE_LENGTH,
  RECOVERY_CODE_LENGTH,
  userIdOf,
  type AttemptReservation,
  type ChallengeFactors,
  type VerifyChallengeResult,
} from './mfa-types';

const { RateLimitError, ValidationError } = errors;

/**
 * The second step of a login (the challenge a password login answers with, and its code check)
 * and the code and password checks of a signed-in account. The per-challenge attempt cap lives
 * here; the per-account one is `mfa-attempts`. Expiry is enforced lazily on read, so a sweep that
 * never runs cannot make a stale challenge usable.
 */
export const createMfaChallenges = (
  {
    strapi,
    auth,
    config,
    challengeQuery,
    attemptsColumnName,
  }: Pick<MfaContext, 'strapi' | 'auth' | 'config' | 'challengeQuery' | 'attemptsColumnName'>,
  deps: Pick<MfaFactors, 'findTotp' | 'hasActiveTotp'> &
    Pick<MfaAttempts, 'isAccountThrottled' | 'reserveAttempt'> &
    Pick<MfaTotp, 'verifyTotpForUser' | 'consumeTotpStep'> &
    Pick<MfaRecoveryCodes, 'consumeRecoveryCode' | 'countUnusedRecoveryCodes'> &
    Pick<MfaEvents, 'recordEvent'> & {
      passkeys: {
        countPasskeys: (userId: string) => Promise<number>;
        passkeysConfigured: () => boolean;
      };
    }
) => {
  const {
    findTotp,
    hasActiveTotp,
    isAccountThrottled,
    reserveAttempt,
    verifyTotpForUser,
    consumeTotpStep,
    consumeRecoveryCode,
    countUnusedRecoveryCodes,
    recordEvent,
    passkeys,
  } = deps;

  /** `bcryptjs.compare(pw, null)` *rejects* rather than returning false, so without the first guard
   * an SSO-only administrator gets a 500 instead of a clean refusal. The step-up offers the password
   * only to an account that has one; the guard stays for any other caller. */
  const assertPassword = async (
    user: { password?: string | null },
    password: string
  ): Promise<void> => {
    if (!user.password) {
      throw new ValidationError(
        'Your account has no local password, so it cannot manage two-factor authentication. Ask an administrator who signs in with a password.',
        { code: MFA_ERROR_CODES.NO_LOCAL_PASSWORD }
      );
    }
    if (!(await auth.validatePassword(password, user.password))) {
      throw new ValidationError('Invalid credentials');
    }
  };

  /** Which ways through a login challenge the account has, for the challenge response. Read before
   * the challenge is created, so a failure cannot orphan one. */
  const challengeFactors = async (userId: string): Promise<ChallengeFactors> => {
    const [totp, passkeyCount, recoveryCodes] = await Promise.all([
      hasActiveTotp(userId),
      passkeys.countPasskeys(userId),
      countUnusedRecoveryCodes(userId),
    ]);
    return {
      totp,
      // The relying party must resolve as well as the account holding a credential, so a
      // misconfigured deployment never offers a button every ceremony would refuse
      passkey: passkeyCount > 0 && passkeys.passkeysConfigured(),
      recoveryCode: recoveryCodes > 0,
    };
  };

  /** `pendingPasswordHash` stages a password reset on the challenge (see the model). */
  const createChallenge = async (
    userId: string,
    options: { pendingPasswordHash?: string } = {}
  ): Promise<{ token: string; expiresIn: number }> => {
    // Checked here as well as in `verifyChallenge`: throttling only one of the two leaves the
    // other as the way around it.
    if (await isAccountThrottled(userId)) {
      throw new RateLimitError();
    }

    const { challengeTtl } = config();
    // Sized as a credential: it is the only thing between an accepted password and a session.
    const token = crypto.randomBytes(32).toString('hex');

    await challengeQuery().create({
      data: {
        token: sha256Hex(token),
        userId: userIdOf(userId),
        purpose: 'login',
        attempts: 0,
        expiresAt: new Date(Date.now() + challengeTtl * 1000),
        consumedAt: null,
        pendingPasswordHash: options.pendingPasswordHash ?? null,
      },
    });

    return { token, expiresIn: challengeTtl };
  };

  /** The DELETE is the consume: whoever removes the row wins, so a token cannot authorise two
   * operations even if both requests present a valid factor. */
  const consumeChallenge = async (challenge: {
    id: unknown;
    userId: string;
    pendingPasswordHash?: string | null;
  }): Promise<VerifyChallengeResult> => {
    const { count } = await challengeQuery().deleteMany({ where: { id: challenge.id } });

    if (count !== 1) {
      return { ok: false as const, reason: 'unusable' as const };
    }
    const userId = String(challenge.userId);
    return challenge.pendingPasswordHash
      ? { ok: true as const, userId, pendingPasswordHash: challenge.pendingPasswordHash }
      : { ok: true as const, userId };
  };

  /**
   * For `verifyChallenge` only, where an unreadable secret must read as "did not match" rather than
   * throw: propagating would make the recovery-code escape hatch unreachable at the one endpoint
   * that accepts it, and would skip the `challenge_failed` event that feeds the throttle.
   */
  const attemptTotp = async (userId: string, code: string) => {
    // An account whose only factor is a passkey has no app to check a code against: a wrong
    // recovery code, not a broken secret, and nothing for the operator's log
    if (!(await findTotp(userId, 'active'))) {
      return { valid: false as const };
    }
    try {
      return await verifyTotpForUser(userId, code);
    } catch (error) {
      // Fires only on a broken or absent secret, never on an ordinary wrong code, so it cannot be used
      // to flood the log.
      strapi.log.warn(
        `Two-factor verification could not check a TOTP code for admin user ${userId}. A recovery code is the way back into this account. Cause: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return { valid: false as const };
    }
  };

  /** No client-supplied factor selector: letting the caller pick which check runs is the classic
   * factor-switching bypass. */
  const verifyChallenge = async (token: string, code: string): Promise<VerifyChallengeResult> => {
    // `login` only: a step-up challenge must never complete a login
    const challenge = await challengeQuery().findOne({
      where: { token: sha256Hex(token), purpose: 'login' },
    });

    if (!challenge || challenge.consumedAt) {
      return { ok: false as const, reason: 'unusable' as const };
    }

    // Fails closed: `new Date('nonsense') <= new Date()` is false, so a malformed `expiresAt` would
    // otherwise be a challenge that never expires.
    const expiresAt = new Date(challenge.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
      return { ok: false as const, reason: 'unusable' as const };
    }

    const attempt = await reserveAttempt(challenge.userId);
    if (!attempt) {
      return { ok: false as const, reason: 'throttled' as const };
    }
    try {
      return await checkChallengeCode(challenge, code, attempt);
    } finally {
      await attempt.settle();
    }
  };

  const checkChallengeCode = async (
    challenge: { id: unknown; userId: string; pendingPasswordHash?: string | null },
    code: string,
    attempt: AttemptReservation
  ): Promise<VerifyChallengeResult> => {
    // `returning` would be the obvious way to judge the new value, but it is unsupported on MySQL.
    // Runs *before* any code is checked, so a crash mid-verification still costs an attempt.
    const accepted = await strapi.db
      .queryBuilder(CHALLENGE_UID)
      .where({ id: challenge.id, attempts: { $lt: config().maxChallengeAttempts } })
      .increment(attemptsColumnName(), 1)
      .execute<number>();

    if (accepted !== 1) {
      // Refused, and the row left alone: a concurrent request may have won the last attempt and
      // already spent its TOTP step or single-use recovery code, and deleting the row here would
      // make its consume fail and burn that code. An exhausted row stays exhausted (nothing resets
      // `attempts`) and can only be removed, by the winner's consume or by the expiry sweep.
      return { ok: false as const, reason: 'exhausted' as const };
    }

    // Dispatch on the code's own shape, never on a client-supplied selector -- that is the
    // factor-switching bypass. It also stops a wrong 6-digit code buying one bcrypt per unused
    // recovery code on an unauthenticated endpoint.
    const normalised = normaliseRecoveryCode(code);

    // The TOTP branch needs the whitespace-stripped code, not the raw submission: `verifyTotp` only
    // trims the ends, so a display-formatted "123 456" dispatches here and then fails its digit check.
    if (normalised.length <= MAX_TOTP_CODE_LENGTH) {
      const totpResult = await attemptTotp(challenge.userId, code.replace(/\s+/g, ''));

      // Single-use across the account, not within one challenge, so a spent code cannot be replayed
      // against a freshly created one (RFC 6238 section 5.2).
      if (totpResult.valid && (await consumeTotpStep(challenge.userId, totpResult.step))) {
        return consumeChallenge(challenge);
      }
    }

    if (
      normalised.length === RECOVERY_CODE_LENGTH &&
      (await consumeRecoveryCode(challenge.userId, code))
    ) {
      await recordEvent(challenge.userId, 'recovery_code_used');
      return consumeChallenge(challenge);
    }

    // Also reached when the code matched no factor's shape. A path that charges one tier but not the
    // other is a hole in the other.
    attempt.spend();
    return { ok: false as const, reason: 'invalid' as const };
  };

  /**
   * Checks a second-factor code of a signed-in user, charging the account's attempt counter. Uses
   * `verifyTotpForUser`, not `attemptTotp`, so the "secret could not be read" error survives; a
   * recovery-shaped code never reaches that branch, so an account with an undecryptable secret can
   * still step up with a recovery code. `only` narrows the check to the kind the caller named,
   * never widens it.
   */
  const assertFactor = async (
    userId: string,
    code: string,
    only?: 'totp' | 'recovery'
  ): Promise<void> => {
    const attempt = await reserveAttempt(userId);
    if (!attempt) {
      throw new RateLimitError();
    }

    try {
      const normalised = normaliseRecoveryCode(code);

      // Without an authenticator app (a passkey-only account) only a recovery code can pass
      if (
        only !== 'recovery' &&
        normalised.length <= MAX_TOTP_CODE_LENGTH &&
        (await findTotp(userId, 'active'))
      ) {
        const totpResult = await verifyTotpForUser(userId, code.replace(/\s+/g, ''));
        if (totpResult.valid && (await consumeTotpStep(userId, totpResult.step))) {
          return;
        }
      }

      if (
        only !== 'totp' &&
        normalised.length === RECOVERY_CODE_LENGTH &&
        (await consumeRecoveryCode(userId, code))
      ) {
        await recordEvent(userId, 'recovery_code_used');
        return;
      }

      attempt.spend();
      throw new ValidationError('Invalid code', { code: MFA_ERROR_CODES.INVALID_CODE });
    } finally {
      await attempt.settle();
    }
  };

  return {
    assertPassword,
    challengeFactors,
    createChallenge,
    verifyChallenge,
    assertFactor,
  };
};

export type MfaChallenges = ReturnType<typeof createMfaChallenges>;
