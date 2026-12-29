import { errors } from '@strapi/utils';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';
import { isMfaFlagOn } from '../mfa/flag';
import { STEP_UP_UID, USER_STATE_UID } from '../mfa/models';
import type { MfaContext } from './mfa-context';
import type { MfaEvents } from './mfa-events';
import type { MfaFactors } from './mfa-factors';
import type { MfaNotices } from './mfa-notices';
import type { MfaSessions } from './mfa-sessions';
import { userIdOf, type OwnFactorRemoval, type RemoveTotpResult } from './mfa-types';

const { PolicyError, ValidationError } = errors;

/**
 * Every way a factor leaves an account: the holder turning two-factor authentication off or
 * removing one factor, an administrator's reset or passkey removal, and the purge of a deleted
 * user. The removals that leave an account with no factor sign its other logins out inside their
 * own transaction, so a failed eviction rolls the removal back.
 */
export const createMfaRemoval = (
  {
    strapi,
    mfaQuery,
    factorQuery,
    stateQuery,
    recoveryQuery,
    challengeQuery,
    eventQuery,
    ensureState,
  }: Pick<
    MfaContext,
    | 'strapi'
    | 'mfaQuery'
    | 'factorQuery'
    | 'stateQuery'
    | 'recoveryQuery'
    | 'challengeQuery'
    | 'eventQuery'
    | 'ensureState'
  >,
  deps: Pick<MfaFactors, 'isEnrolled' | 'findTotp' | 'hasActiveTotp' | 'passkeysUsable'> &
    Pick<MfaEvents, 'recordEvent'> &
    Pick<MfaNotices, 'notify'> &
    Pick<MfaSessions, 'evictOtherLogins' | 'invalidateAllSessions'> & {
      trustedDevices: { clearTrustedDevices: (userId: string) => Promise<unknown> };
      passkeys: {
        countStoredPasskeys: (userId: string) => Promise<number>;
        clearPasskeys: (userId: string) => Promise<number>;
        deletePasskey: (
          userId: string,
          id: string,
          hooks: { lock?: () => Promise<void>; afterDelete?: () => Promise<void> }
        ) => Promise<boolean>;
      };
    }
) => {
  const {
    isEnrolled,
    findTotp,
    hasActiveTotp,
    passkeysUsable,
    recordEvent,
    notify,
    evictOtherLogins,
    invalidateAllSessions,
    trustedDevices,
    passkeys,
  } = deps;

  /** Every factor, the passkeys included: a passkey that still satisfied challenges would be a
   * second factor on an account that has none. Called inside the caller's transaction. */
  const removeEveryFactor = async (userId: string): Promise<void> => {
    await factorQuery().deleteMany({ where: { userId: userIdOf(userId) } });
    await clearFactorlessCredentials(userId);
  };

  /** Inside the removal's transaction, once the last factor is gone: the other devices signed out,
   * then the `disabled` event. */
  const endLastFactor = async (
    userId: string,
    { keepSessionId, metadata = {} }: OwnFactorRemoval
  ): Promise<void> => {
    await evictOtherLogins(userId, keepSessionId);
    await recordEvent(userId, 'disabled', metadata);
  };

  /**
   * The account holder turning two-factor authentication off. One transaction, all of it: the other
   * devices are signed out first, and a failure part way through (the eviction included) leaves
   * the factors, recovery codes and sessions as they were.
   */
  const disable = async (userId: string, removal: OwnFactorRemoval = {}): Promise<void> => {
    await strapi.db.transaction(async () => {
      await evictOtherLogins(userId, removal.keepSessionId);
      await removeEveryFactor(userId);
      await recordEvent(userId, 'disabled', removal.metadata ?? {});
    });
    // After the commit, so a removal that was rolled back announces nothing
    notify(userId, 'disabled');
  };

  /**
   * What only makes sense beside an active factor: the recovery codes (a fallback, not a factor),
   * pending challenges, trusted devices and a pending passkey ceremony. Called inside the caller's
   * transaction once the account has no factor left.
   */
  const clearFactorlessCredentials = async (userId: string): Promise<void> => {
    const where = { userId: userIdOf(userId) };
    await recoveryQuery().deleteMany({ where });
    await challengeQuery().deleteMany({ where });
    await trustedDevices.clearTrustedDevices(userId);
    await factorQuery().deleteMany({ where: { ...where, status: 'pending' } });
    await stateQuery().updateMany({
      where,
      data: { passkeyRegistrationChallenge: null, passkeyRegistrationChallengeExpiresAt: null },
    });
  };

  /**
   * Serialises the factor removals of one account: the first statement of their transaction locks
   * the account's state row, so a second removal waits for the first to commit and then sees what
   * it removed. Without it, removing the app and the only passkey at once could each see the other
   * factor still there, and together leave a required account with none. SQLite runs one write
   * transaction at a time, and does not support the lock.
   */
  const lockFactors = async (userId: string): Promise<void> => {
    const client = strapi.db.dialect?.client;
    if (!client || client === 'sqlite') {
      return;
    }
    await strapi.db
      .queryBuilder(USER_STATE_UID)
      .select('id')
      .where({ userId: userIdOf(userId) })
      .forUpdate()
      .execute();
  };

  const requiredError = () =>
    new PolicyError(
      'Two-factor authentication is required for your account and cannot be disabled.',
      { code: MFA_ERROR_CODES.REQUIRED }
    );

  /**
   * Inside the removal's transaction, after a factor went: whether that was the last one. If it
   * was and the account must keep two-factor authentication, it throws, which rolls the removal
   * back: the decision is made on the state this transaction sees, not on an earlier read a
   * concurrent removal could have made stale. Otherwise a last factor leaves the account as
   * `disable` leaves it.
   */
  const settleAfterFactorRemoval = async (userId: string, required: boolean): Promise<boolean> => {
    if (await isEnrolled(userId)) {
      return false;
    }
    if (required) {
      throw requiredError();
    }
    await clearFactorlessCredentials(userId);
    return true;
  };

  /** Whether removing the authenticator app would leave the account with no factor at all. */
  const isTotpLastFactor = async (userId: string): Promise<boolean> =>
    (await passkeys.countStoredPasskeys(userId)) === 0;

  /** The refusals of `removeTotp` that need no credential, so the controller can run them before
   * a code is spent on a request that cannot succeed. */
  const assertTotpRemovable = async (userId: string): Promise<void> => {
    if (!(await findTotp(userId, 'active'))) {
      throw new ValidationError('Two-factor authentication is not set up for this account');
    }
    if (!(await isTotpLastFactor(userId)) && !(await passkeysUsable())) {
      throw new ValidationError(
        'Your passkeys cannot be used to log in right now, so your authenticator app cannot be removed.',
        { code: MFA_ERROR_CODES.TOTP_ONLY_USABLE_FACTOR }
      );
    }
  };

  /**
   * Removes the authenticator app, active and pending, and nothing else: the passkeys stay. When it
   * was the last factor the account is left exactly as `disable` leaves it, and refused when
   * `required` says the account must keep a factor. Refused while the passkeys left behind could
   * not be used to log in (the policy is off or the deployment cannot run a ceremony): the account
   * would keep challenging with only its recovery codes to answer.
   */
  const removeTotp = async (
    userId: string,
    { required, ...removal }: { required: boolean } & OwnFactorRemoval
  ): Promise<RemoveTotpResult> => {
    await assertTotpRemovable(userId);
    // Outside the transaction: a racing first insert fails on the unique index, which would abort
    // a Postgres transaction
    await ensureState(userId);
    const lastFactor = await strapi.db.transaction(async () => {
      await lockFactors(userId);
      await factorQuery().deleteMany({ where: { userId: userIdOf(userId), type: 'totp' } });
      if (await settleAfterFactorRemoval(userId, required)) {
        await endLastFactor(userId, removal);
        return true;
      }
      await recordEvent(userId, 'authenticator_removed', removal.metadata ?? {});
      return false;
    });

    notify(userId, lastFactor ? 'disabled' : 'authenticator_removed');
    return { lastFactor };
  };

  /** The account's own passkey removal: as `removeTotp`, the last factor is refused when
   * `required`, and otherwise leaves the account as `disable` leaves it. */
  const deletePasskey = async (
    userId: string,
    id: string,
    { required, ...removal }: { required: boolean } & OwnFactorRemoval
  ): Promise<{ deleted: boolean; lastFactor: boolean }> => {
    await ensureState(userId);
    let lastFactor = false;
    const deleted = await passkeys.deletePasskey(userId, id, {
      lock: () => lockFactors(userId),
      async afterDelete() {
        lastFactor = await settleAfterFactorRemoval(userId, required);
        if (lastFactor) {
          await endLastFactor(userId, removal);
        }
      },
    });
    if (deleted && lastFactor) {
      notify(userId, 'disabled');
    }
    return { deleted, lastFactor };
  };

  /** Whether removing passkey `id` would leave the account with no factor, so the controller can
   * apply `/mfa/disable`'s refusal before anything is spent. The service checks again, atomically. */
  const isPasskeyLastFactor = async (userId: string): Promise<boolean> =>
    !(await hasActiveTotp(userId)) && (await passkeys.countStoredPasskeys(userId)) <= 1;

  /**
   * An administrator removing another user's passkeys. When they were the user's last factor the
   * account is left as a reset leaves it: every session signed out, inside the transaction, so a
   * failed eviction puts the passkeys back. The events are recorded only when something was
   * removed, so an administrator acting on an empty list leaves no notice behind.
   */
  const clearPasskeys = async (
    userId: string,
    { byUserId }: { byUserId: string }
  ): Promise<{ count: number; lastFactor: boolean }> => {
    await ensureState(userId);
    const result = await strapi.db.transaction(async () => {
      await lockFactors(userId);
      const count = await passkeys.clearPasskeys(userId);
      const lastFactor = count > 0 ? await settleAfterFactorRemoval(userId, false) : false;
      if (lastFactor) {
        await evictOtherLogins(userId);
        await recordEvent(userId, 'disabled', { byUserId });
      }
      if (count > 0) {
        await recordEvent(userId, 'passkey_removed', { byUserId, count });
      }
      return { count, lastFactor };
    });

    if (result.lastFactor) {
      notify(userId, 'disabled', { byUserId });
    }
    if (result.count > 0) {
      notify(userId, 'passkey_removed', { byUserId, count: result.count });
    }
    return result;
  };

  /**
   * The only operation that lowers someone's protection without their consent, hence the session
   * eviction: a reset prompted by a suspected compromise must not leave the attacker signed in.
   * One transaction: the sessions go before the factors, and a failure anywhere (the eviction or
   * the event write) leaves the factors where they were.
   */
  const resetUser = async (
    userId: string,
    actor: { byUserId?: string; via?: 'cli' } = {}
  ): Promise<void> => {
    await strapi.db.transaction(async () => {
      await invalidateAllSessions(userId);
      await removeEveryFactor(userId);
      await recordEvent(userId, 'reset', {
        ...(actor.byUserId ? { byUserId: actor.byUserId } : {}),
        ...(actor.via ? { via: actor.via } : {}),
      });
    });

    // Not awaited, so the HTTP response never waits on the mail provider. The CLI waits for it
    // through `settlePendingNotices` before it exits.
    notify(userId, 'reset', actor.byUserId ? { byUserId: actor.byUserId } : {});
  };

  /**
   * Everything this feature stored about a user, for when the user itself is deleted. The foreign
   * keys cascade the same rows; this keeps the delete independent of whether the database enforces
   * them. With the flag off there is nothing to purge: the models do not exist, and the cascade
   * and the boot reconcile cover what a deleted user leaves behind.
   */
  const purgeUser = async (userId: string): Promise<void> => {
    if (!isMfaFlagOn(strapi)) {
      return;
    }
    const where = { userId: userIdOf(userId) };
    await strapi.db.transaction(async () => {
      await recoveryQuery().deleteMany({ where });
      await challengeQuery().deleteMany({ where });
      await mfaQuery(STEP_UP_UID).deleteMany({ where });
      await trustedDevices.clearTrustedDevices(userId);
      await factorQuery().deleteMany({ where });
      await stateQuery().deleteMany({ where });
      await eventQuery().deleteMany({ where });
    });
  };

  return {
    disable,
    removeTotp,
    assertTotpRemovable,
    isTotpLastFactor,
    deletePasskey,
    isPasskeyLastFactor,
    clearPasskeys,
    resetUser,
    purgeUser,
  };
};

export type MfaRemoval = ReturnType<typeof createMfaRemoval>;
