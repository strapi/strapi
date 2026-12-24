import { errors } from '@strapi/utils';
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  generateTotpSecret,
  verifyTotp,
} from '../utils/totp';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';
import type { MfaContext } from './mfa-context';
import type { MfaAttempts } from './mfa-attempts';
import type { MfaEnforcementModule } from './mfa-enforcement';
import type { MfaEvents } from './mfa-events';
import type { MfaFactors } from './mfa-factors';
import type { MfaNotices } from './mfa-notices';
import type { MfaRecoveryCodes } from './mfa-recovery-codes';
import type { MfaSessions } from './mfa-sessions';
import { userIdOf, type AttemptReservation, type OwnFactorRemoval } from './mfa-types';

const { ApplicationError, RateLimitError, ValidationError } = errors;

/** The authenticator app: its encrypted secret, enrolment, and the checks of its codes. */
export const createMfaTotp = (
  {
    strapi,
    encryption,
    config,
    canEncryptSecrets,
    loadUser,
    factorQuery,
    challengeQuery,
  }: Pick<
    MfaContext,
    | 'strapi'
    | 'encryption'
    | 'config'
    | 'canEncryptSecrets'
    | 'loadUser'
    | 'factorQuery'
    | 'challengeQuery'
  >,
  deps: Pick<MfaFactors, 'findTotp' | 'isEnrolled'> &
    Pick<MfaAttempts, 'reserveAttempt'> &
    Pick<MfaRecoveryCodes, 'hashRecoveryCodes' | 'storeRecoveryCodes'> &
    Pick<MfaEnforcementModule, 'clearEnforcementStamps'> &
    Pick<MfaEvents, 'recordEvent'> &
    Pick<MfaNotices, 'notify'> &
    Pick<MfaSessions, 'evictOtherLogins'> & {
      clearTrustedDevices: (userId: string) => Promise<unknown>;
      clearPasskeys: (userId: string) => Promise<unknown>;
    }
) => {
  const {
    findTotp,
    isEnrolled,
    reserveAttempt,
    hashRecoveryCodes,
    storeRecoveryCodes,
    clearEnforcementStamps,
    clearTrustedDevices,
    clearPasskeys,
  } = deps;

  /** Both calls must sit inside the guard: `encryption.decrypt` and `base32Decode` throw rather than
   * returning null, so a malformed stored value otherwise becomes an unhandled 500. */
  const readSecret = (userId: string, ciphertext: string | null | undefined): Buffer => {
    if (!ciphertext) {
      throw new ValidationError('Two-factor authentication is not set up for this account');
    }

    let secret: Buffer | null = null;
    try {
      const decrypted = encryption.decrypt(ciphertext);
      if (decrypted) {
        secret = base32Decode(decrypted);
      }
    } catch {
      secret = null;
    }

    if (!secret) {
      // The operator gets the diagnosis; the user gets what they can do about it. A Cloud customer
      // has no shell to run a CLI command in, and backticks render literally in the panel.
      strapi.log.error(
        `The two-factor secret of admin user ${userId} could not be decrypted. This usually means the admin encryption key changed. Recover the account with \`strapi admin:reset-user-mfa\`, or have the user log in with a recovery code.`
      );
      throw new ApplicationError(
        'Your two-factor secret could not be read. Use a recovery code to log in, or ask an administrator to reset two-factor authentication for your account.',
        { code: MFA_ERROR_CODES.SECRET_UNREADABLE }
      );
    }

    return secret;
  };

  /**
   * What an enrolment cannot do without, checked before the controller spends the step-up: an
   * account with no local password signs in through its identity provider, which owns its second
   * factor, and a secret cannot be stored without the encryption key.
   */
  const assertEnrolmentPossible = async (userId: string): Promise<void> => {
    const user = await loadUser(userId);
    if (!user.password) {
      throw new ValidationError(
        'Your account has no local password, so it cannot set up two-factor authentication. Your identity provider handles it.',
        { code: MFA_ERROR_CODES.NO_LOCAL_PASSWORD }
      );
    }
    if (!canEncryptSecrets()) {
      throw new ApplicationError(
        'Cannot enable two-factor authentication because the admin encryption key is not configured. Set ENCRYPTION_KEY and restart.'
      );
    }
  };

  /**
   * Stores a pending secret. The caller has spent a step-up for `mfa.enrol`, and the step-up method
   * matrix is what makes that enough: an account with a factor (replacing its authenticator, or
   * adding one beside a passkey) proved a second factor, an account with none proved its password.
   */
  const beginEnrolment = async (userId: string) => {
    const user = await loadUser(userId);

    const secret = generateTotpSecret();
    const encoded = base32Encode(secret);
    const encrypted = encryption.encrypt(encoded);

    if (!encrypted) {
      throw new ApplicationError(
        'Cannot enable two-factor authentication because the admin encryption key is not configured. Set ENCRYPTION_KEY and restart.'
      );
    }

    // Pending, never active: the next attempt replaces it, so an abandoned flow needs no cleanup.
    await strapi.db.transaction(async () => {
      await factorQuery().deleteMany({
        where: { userId: userIdOf(userId), type: 'totp', status: 'pending' },
      });
      await factorQuery().create({
        data: { userId: userIdOf(userId), type: 'totp', status: 'pending', secret: encrypted },
      });
    });

    return {
      secret: encoded,
      otpauthUri: buildOtpauthUri({
        secret,
        label: user.email,
        issuer: config().issuer ?? strapi.config.get('info.name', 'Strapi'),
        digits: config().digits,
        step: config().step,
      }),
    };
  };

  const verifyTotpForUser = async (userId: string, code: string) => {
    const factor = await findTotp(userId, 'active');
    const secret = readSecret(userId, factor?.secret);
    const { digits, step, window } = config();

    return verifyTotp({ secret, code, digits, step, window });
  };

  /** The replay guard: one conditional UPDATE whose affected-row count is the decision, so two
   * concurrent requests carrying the same code cannot both succeed. */
  const consumeTotpStep = async (userId: string, step: number): Promise<boolean> => {
    // A single watermark, not a set of spent steps: with `window.back` set, a legitimate code for
    // an earlier step is refused once a later one has been spent.
    const { count } = await factorQuery().updateMany({
      where: {
        userId: userIdOf(userId),
        type: 'totp',
        status: 'active',
        $or: [{ lastUsedStep: null }, { lastUsedStep: { $lt: step } }],
      },
      data: { lastUsedStep: step },
    });

    return count === 1;
  };

  const completeEnrolment = async (userId: string, code: string) => {
    // Charged at the account tier like every other code check, so the bound on guesses against
    // this account does not depend on how the route limiter happens to key the request. A `setup`
    // attempt writes no event row: a typo while scanning the QR code is not a security event.
    const attempt = await reserveAttempt(userId, 'setup');
    if (!attempt) {
      throw new RateLimitError();
    }
    try {
      return await promotePendingSecret(userId, code, attempt);
    } finally {
      await attempt.settle();
    }
  };

  const promotePendingSecret = async (
    userId: string,
    code: string,
    attempt: AttemptReservation
  ) => {
    const pendingRow = await findTotp(userId, 'pending');
    if (!pendingRow?.secret) {
      throw new ValidationError('No enrolment in progress', { code: MFA_ERROR_CODES.NO_ENROLMENT });
    }

    const pending = readSecret(userId, pendingRow.secret);
    const { digits, step, window } = config();
    const result = verifyTotp({
      secret: pending,
      code: code.replace(/\s+/g, ''),
      digits,
      step,
      window,
    });
    if (!result.valid) {
      attempt.spend();
      throw new ValidationError('Invalid code', { code: MFA_ERROR_CODES.INVALID_CODE });
    }

    // Steps are wall-clock indices shared by both secrets, so the replay guard carries over: the
    // pending row takes the active one's watermark, and a code spent on either is refused on the
    // other. Conditional, like `consumeTotpStep`, so the same code cannot confirm twice.
    const active = await findTotp(userId, 'active');
    const activeStep = active?.lastUsedStep == null ? null : Number(active.lastUsedStep);
    if (activeStep !== null && activeStep >= result.step) {
      attempt.spend();
      throw new ValidationError('Invalid code', { code: MFA_ERROR_CODES.INVALID_CODE });
    }
    const { count: stepped } = await factorQuery().updateMany({
      where: {
        id: pendingRow.id,
        status: 'pending',
        $or: [{ lastUsedStep: null }, { lastUsedStep: { $lt: result.step } }],
      },
      data: { lastUsedStep: result.step },
    });
    if (stepped !== 1) {
      attempt.spend();
      throw new ValidationError('Invalid code', { code: MFA_ERROR_CODES.INVALID_CODE });
    }

    const replaced = Boolean(active?.secret);
    // Read before the activation below: a first factor is what an earlier enrolment's leftovers
    // must not survive. Adding an authenticator app beside a passkey is not a first factor.
    const firstFactor = !replaced && !(await isEnrolled(userId));

    // `storeRecoveryCodes` deletes the existing set first, so committing it alone would rotate a
    // replacing user's codes to values the errored response never returned. The pending row is
    // matched by id and status, so a `disable` racing in between is not silently undone. The codes
    // are hashed before the transaction opens, for the reason `hashRecoveryCodes` gives.
    const { codes, rows } = await hashRecoveryCodes(userId);

    const recoveryCodes = await strapi.db.transaction(async () => {
      await storeRecoveryCodes(userId, rows);

      const { count } = await factorQuery().updateMany({
        where: { id: pendingRow.id, status: 'pending' },
        data: {
          status: 'active',
          // A replacement keeps the date 2FA was first turned on
          activatedAt: replaced ? (active?.activatedAt ?? new Date()) : new Date(),
        },
      });

      if (count !== 1) {
        throw new ValidationError('No enrolment in progress', {
          code: MFA_ERROR_CODES.NO_ENROLMENT,
        });
      }

      // At most one active TOTP: the retired authenticator, and any pending row left by a racing
      // enrolment, go now
      await factorQuery().deleteMany({
        where: { userId: userIdOf(userId), type: 'totp', id: { $ne: pendingRow.id } },
      });

      // Enrolling satisfies any enforcement requirement. Clearing the lock is defensive: it cannot
      // be set on an account holding a session.
      await clearEnforcementStamps(userId);

      // The trusts on file were granted against the authenticator just retired. On a first
      // enrolment there should be none, nor any passkey or challenge: anything found belongs to an
      // earlier enrolment and must not be honoured against this one. A replacement, or an app added
      // beside a passkey, keeps the passkeys: they are separate factors the user still holds.
      // Recovery codes need nothing here: `storeRecoveryCodes` above replaced the whole set.
      if (replaced || firstFactor) {
        await clearTrustedDevices(userId);
      }
      if (firstFactor) {
        await clearPasskeys(userId);
        await challengeQuery().deleteMany({ where: { userId: userIdOf(userId) } });
      }

      return codes;
    });

    return { recoveryCodes, replaced };
  };

  /**
   * `completeEnrolment`, then every other login of the account signed out: a session that
   * predates the account's second factor (or its replacement) must not outlive it. The caller's
   * own login (`keepSessionId`) stays signed in. Adding a passkey does not do this.
   *
   * A first enrolment is recorded already seen: the user just did it, and every other login
   * learns of it anyway, by the email and by being asked for a code at its next login. Raising
   * it as a security notice after every login only taught people to ignore the notice. A
   * replaced authenticator stays a notice: it is the step an attacker holding the session takes.
   */
  const confirmEnrolment = async (
    userId: string,
    code: string,
    { keepSessionId, metadata = {} }: OwnFactorRemoval = {}
  ): Promise<{ recoveryCodes: string[]; replaced: boolean }> => {
    const result = await completeEnrolment(userId, code);
    await deps.evictOtherLogins(userId, keepSessionId);
    const event = result.replaced ? 'authenticator_replaced' : 'enabled';
    await deps.recordEvent(userId, event, metadata, { seen: event === 'enabled' });
    deps.notify(userId, event);
    return result;
  };

  return {
    assertEnrolmentPossible,
    beginEnrolment,
    completeEnrolment,
    confirmEnrolment,
    verifyTotpForUser,
    consumeTotpStep,
  };
};

export type MfaTotp = ReturnType<typeof createMfaTotp>;
