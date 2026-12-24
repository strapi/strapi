import type { Data } from '@strapi/types';
import { isMfaFlagOn } from '../mfa/flag';
import { readAdminStoreValue, writeAdminStoreValue } from '../mfa/admin-store';
import { readMfaEnforcement } from '../mfa/settings';
import type { MfaContext } from './mfa-context';
import type { MfaEvents } from './mfa-events';
import type { MfaFactors } from './mfa-factors';
import type { MfaNotices } from './mfa-notices';
import type { MfaRequirement } from './mfa-requirement';
import type { MfaSessions } from './mfa-sessions';
import { FEATURE_STATE_KEY, userIdOf, type AdminUserRow, type EnforceOutcome } from './mfa-types';

/**
 * The enforcement clock of a required account: the grace period stamped at its first session
 * without a usable factor, the lock when it runs out, and the administrator's unlock.
 */
export const createMfaEnforcement = (
  {
    strapi,
    isEnabled,
    userQuery,
    stateQuery,
    findState,
    ensureState,
  }: Pick<
    MfaContext,
    'strapi' | 'isEnabled' | 'userQuery' | 'stateQuery' | 'findState' | 'ensureState'
  >,
  {
    isMfaRequiredFor,
    hasUsableFactor,
    recordEvent,
    notify,
    invalidateAllSessions,
  }: Pick<MfaRequirement, 'isMfaRequiredFor'> &
    Pick<MfaFactors, 'hasUsableFactor'> &
    Pick<MfaEvents, 'recordEvent'> &
    Pick<MfaNotices, 'notify'> &
    Pick<MfaSessions, 'invalidateAllSessions'>
) => {
  /**
   * Whether `enforce` would refuse the account's next session, decided as it decides it but
   * read-only: it stamps and clears nothing. A stored lock counts only while enforcement is on, the
   * account is still required and it has no usable factor; with `countExpiredGrace`, so does a
   * grace period that has run out, which `enforce` would turn into a lock.
   *
   * `assumeLocalPassword` judges the requirement as if the account had a local password: an invited
   * user has none until registering saves one, and is required from then on.
   */
  const wouldRefuseSession = async (
    userId: Data.ID,
    {
      countExpiredGrace = false,
      assumeLocalPassword = false,
    }: { countExpiredGrace?: boolean; assumeLocalPassword?: boolean } = {}
  ): Promise<boolean> => {
    if (!isEnabled()) {
      return false;
    }
    const state = await findState(String(userId));
    const graceUntil = state?.graceUntil;
    const graceExpired =
      countExpiredGrace && graceUntil != null && new Date(graceUntil) <= new Date();
    if (!state?.lockedAt && !graceExpired) {
      return false;
    }
    const enforcement = await readMfaEnforcement(strapi);
    if (enforcement.mode === 'off') {
      return false;
    }
    const row = (await userQuery().findOne({
      where: { id: userId },
      populate: ['roles'],
    })) as AdminUserRow | null;
    if (!row) {
      return false;
    }
    // Only the presence of a password is read by the requirement, never its value
    const judged = assumeLocalPassword && !row.password ? { ...row, password: 'set' } : row;
    if (!(await isMfaRequiredFor(judged, enforcement))) {
      return false;
    }
    return !(await hasUsableFactor(String(userId)));
  };

  /**
   * Whether the account is locked out for missing its enrolment deadline, decided as password login
   * decides it (`evaluateEnforcement`): a stored lock counts only while enforcement is on, the
   * account is still required and it has no usable factor. Read-only: it stamps and clears nothing.
   * An admin API token the account owns is refused while this holds. False without a query while
   * the feature is off (flag or kill switch), and a single query for an account with no lock.
   */
  const isLocked = (userId: Data.ID): Promise<boolean> => wouldRefuseSession(userId);

  const DAY_MS = 24 * 60 * 60 * 1000;

  /** One conditional UPDATE each; read-then-write would let a refresh-path lock race an
   * administrator's unlock and silently win. */
  const stampGrace = async (userId: string, graceUntil: Date): Promise<boolean> => {
    await ensureState(userId);
    const { count } = await stateQuery().updateMany({
      where: { userId: userIdOf(userId), graceUntil: null, lockedAt: null },
      data: { graceUntil },
    });
    return count === 1;
  };

  /** The `$lte now` precondition fails the lock if anything rewrote `graceUntil` since the read. */
  const lockAccount = async (userId: string, now: Date): Promise<boolean> => {
    const { count } = await stateQuery().updateMany({
      where: { userId: userIdOf(userId), lockedAt: null, graceUntil: { $lte: now } },
      data: { lockedAt: now },
    });
    return count === 1;
  };

  /**
   * A role change can make an account newly required while it still carries a grace stamp from an
   * earlier requirement, whose clock kept running: it would be locked at its next session with no
   * warning. A stamp on an account that was *not* required before the change is stale by
   * definition -- its next session would have cleared it -- so it is cleared here. Locks stay.
   * `previous` is the row before the change, with its roles.
   */
  const clearGraceIfStale = async (previous: AdminUserRow): Promise<void> => {
    if (!isMfaFlagOn(strapi)) {
      return;
    }
    const state = await findState(String(previous.id));
    if (!state?.graceUntil || state.lockedAt) {
      return;
    }
    if (await isMfaRequiredFor(previous)) {
      return;
    }
    await stateQuery().updateMany({
      where: { userId: userIdOf(previous.id), lockedAt: null },
      data: { graceUntil: null },
    });
  };

  /**
   * Whether enforcement ran at the last boot, so the first boot after the future flag or
   * `admin.auth.mfa.enabled` was off can tell. Grace clocks kept running while it was off, so
   * without this a re-enable after more than `graceDays` locks every graced user at their next
   * session with no warning. The stamps are cleared instead, and each user's next session starts a
   * fresh window; locks stay. The settings-level `off` has the same treatment in `updateSettings`.
   *
   * No stored marker counts as "was off": that is the first boot of a version with the feature.
   */
  const syncFeatureState = async (): Promise<void> => {
    const stored = (await readAdminStoreValue(strapi, FEATURE_STATE_KEY)) as
      { enabled?: unknown } | null | undefined;
    const enabled = isEnabled();

    // With the flag off, write only to record that a feature which was on is now off. An install
    // that never turned the flag on gets no write at all, as on a version without the feature.
    if (!isMfaFlagOn(strapi) && stored?.enabled !== true) {
      return;
    }

    if (enabled && stored?.enabled !== true) {
      await stateQuery().updateMany({
        where: { lockedAt: null, graceUntil: { $notNull: true } },
        data: { graceUntil: null },
      });
    }
    if (stored?.enabled !== enabled) {
      await writeAdminStoreValue(strapi, FEATURE_STATE_KEY, { enabled });
    }
  };

  const clearEnforcementStamps = async (userId: string): Promise<void> => {
    await stateQuery().updateMany({
      where: { userId: userIdOf(userId) },
      data: { graceUntil: null, lockedAt: null },
    });
  };

  /** Reloads the row itself, so callers may pass a partial user. `retried` bounds the single re-read
   * taken when a conditional update finds its precondition gone. */
  const evaluateEnforcement = async (
    user: { id: Data.ID },
    retried: boolean
  ): Promise<EnforceOutcome> => {
    if (!isEnabled()) {
      return { outcome: 'none' };
    }

    const row = (await userQuery().findOne({
      where: { id: user.id },
      populate: ['roles'],
    })) as AdminUserRow | null;
    if (!row) {
      return { outcome: 'refused' };
    }
    const userId = String(row.id);

    const enforcement = await readMfaEnforcement(strapi);
    if (enforcement.mode === 'off') {
      return { outcome: 'none' };
    }

    const state = await findState(userId);

    if (!(await isMfaRequiredFor(row, enforcement))) {
      if (state?.graceUntil || state?.lockedAt) {
        await clearEnforcementStamps(userId);
      }
      return { outcome: 'none' };
    }

    // A usable factor, not merely a stored one: a passkey the organisation no longer accepts does
    // not satisfy the requirement, so its holder gets a grace period to set up an authenticator app
    if (await hasUsableFactor(userId)) {
      return { outcome: 'none' };
    }

    if (state?.lockedAt) {
      return { outcome: 'refused' };
    }

    const now = new Date();

    if (!state?.graceUntil) {
      const graceUntil = new Date(now.getTime() + enforcement.graceDays * DAY_MS);
      if (await stampGrace(userId, graceUntil)) {
        await recordEvent(userId, 'grace_started', { graceUntil: graceUntil.toISOString() });
        return { outcome: 'grace', graceUntil };
      }
      // Lost a race with another first session (or an unlock). The row now says what to do.
      if (retried) {
        strapi.log.warn(
          `Two-factor enforcement could not stamp or lock admin user ${userId} after a retry; refusing the session.`
        );
        return { outcome: 'refused' };
      }
      return evaluateEnforcement(user, true);
    }

    const graceUntil = new Date(state.graceUntil);
    if (graceUntil > now) {
      return { outcome: 'grace', graceUntil };
    }

    if (await lockAccount(userId, now)) {
      // Sessions first: a failing event write must never leave a live session past the lock.
      await invalidateAllSessions(userId);
      await recordEvent(userId, 'locked', { graceUntil: graceUntil.toISOString() });
      notify(userId, 'locked');
      return { outcome: 'refused' };
    }

    // Precondition gone: an unlock landed between the read and the lock. Re-read once.
    if (retried) {
      strapi.log.warn(
        `Two-factor enforcement could not stamp or lock admin user ${userId} after a retry; refusing the session.`
      );
      return { outcome: 'refused' };
    }
    return evaluateEnforcement(user, true);
  };

  const enforce = (user: { id: Data.ID }): Promise<EnforceOutcome> =>
    evaluateEnforcement(user, false);

  /** No grace is stamped here: the user's next session starts a fresh window, so an unlock while
   * they are away cannot re-lock them unseen. */
  const unlock = async (
    userId: string,
    actor: { byUserId?: string; via?: 'cli' }
  ): Promise<boolean> => {
    const { count } = await stateQuery().updateMany({
      where: { userId: userIdOf(userId), lockedAt: { $notNull: true } },
      data: { lockedAt: null, graceUntil: null },
    });
    if (count !== 1) {
      return false;
    }

    await recordEvent(userId, 'unlocked', {
      ...(actor.byUserId ? { byUserId: actor.byUserId } : {}),
      ...(actor.via ? { via: actor.via } : {}),
    });
    notify(userId, 'unlocked', actor.byUserId ? { byUserId: actor.byUserId } : {});
    return true;
  };

  return {
    isLocked,
    wouldRefuseSession,
    clearGraceIfStale,
    syncFeatureState,
    clearEnforcementStamps,
    enforce,
    unlock,
  };
};

export type MfaEnforcementModule = ReturnType<typeof createMfaEnforcement>;
