import { USER_STATE_UID } from '../mfa/models';
import type { MfaContext } from './mfa-context';
import type { MfaEvents } from './mfa-events';
import type { MfaNotices } from './mfa-notices';
import {
  userIdOf,
  type AttemptKind,
  type AttemptReservation,
  type MfaUserStateRow,
} from './mfa-types';

/**
 * The per-account tier of the two-tier attempt limit (the per-challenge tier is in
 * `mfa-challenges`). Two tiers because either alone is a bypass: the per-challenge cap is exact,
 * and the per-account one stops an attacker with a valid password minting a fresh challenge
 * after every few guesses (NIST SP 800-63B).
 */
export const createMfaAttempts = (
  {
    strapi,
    config,
    stateQuery,
    findState,
    ensureState,
    attemptsColumnName,
  }: Pick<
    MfaContext,
    'strapi' | 'config' | 'stateQuery' | 'findState' | 'ensureState' | 'attemptsColumnName'
  >,
  { recordEvent, notify }: { recordEvent: MfaEvents['recordEvent']; notify: MfaNotices['notify'] }
) => {
  /** When the account's current attempt window started, or null when it has expired (or never
   * started): an expired window counts as no failures. */
  const liveWindowStart = (state: MfaUserStateRow | null, since: Date): Date | null => {
    if (!state?.failedAttemptsWindowStartedAt) {
      return null;
    }
    const startedAt = new Date(state.failedAttemptsWindowStartedAt);
    return startedAt > since ? startedAt : null;
  };

  /**
   * Whether the account has spent its attempts in the current window. A read, so approximate under
   * concurrency: this is the check for paths that evaluate no code (creating a challenge, the
   * passkey options), while every code check reserves through `reserveAttempt`. Reservations in
   * flight count, as they did when the counter was event rows.
   */
  const isAccountThrottled = async (userId: string): Promise<boolean> => {
    const { maxUserAttempts, userAttemptWindow } = config();
    const since = new Date(Date.now() - userAttemptWindow * 1000);
    const state = await findState(userId);

    if (!liveWindowStart(state, since)) {
      return false;
    }
    return Number(state?.failedAttempts ?? 0) >= maxUserAttempts;
  };

  /**
   * The exact per-account tier. Checking `isAccountThrottled` and then verifying lets every
   * concurrent request read the same count, so a burst could spend far more than
   * `maxUserAttempts` guesses. So the attempt is counted *first*, on the account's state row:
   *  1. a window that has expired restarts at zero: `UPDATE ... SET failed_attempts = 0,
   *     window_started_at = now WHERE user_id = ? AND (window_started_at IS NULL OR
   *     window_started_at <= since)`. Two requests racing here both match only while the window is
   *     expired; the first restarts it and the second, re-evaluating its WHERE, matches nothing.
   *  2. the window start is read back, then one conditional increment, `... SET failed_attempts =
   *     failed_attempts + 1 WHERE user_id = ? AND window_started_at = <read> AND failed_attempts <
   *     max`, whose affected-row count is the decision. The database serialises the increments of
   *     one row, so no more than `maxUserAttempts` reservations are ever granted in a window. The
   *     reservation keeps the window it was counted in, and a refund applies only to that window:
   *     a refund landing after a restart must not lower the new window's count.
   * Each is one autocommit statement on one row, so the row lock lasts only that statement: a
   * factor removal holding `lockFactors`' lock makes it wait, never deadlock, because no
   * statement holds a lock while asking for another.
   *
   * The window is fixed, not rolling: it starts at the first attempt after the previous one
   * expired, and the count restarts when it ends.
   *
   * Every caller must `settle` in a `finally`. A spent `challenge` attempt keeps its count and
   * writes one `challenge_failed` notice row (the account holder's "someone has your password"); a
   * spent `setup` attempt keeps its count and writes nothing. Anything else -- a success, a refusal
   * that verified nothing, an error -- gives the attempt back, so only wrong codes count against
   * the account and a successful login writes no row at all.
   *
   * The state row is created on first use, outside any transaction (`ensureState`). None of the
   * callers runs inside one.
   */
  const reserveAttempt = async (
    userId: string,
    kind: AttemptKind = 'challenge'
  ): Promise<AttemptReservation | null> => {
    const { maxUserAttempts, userAttemptWindow } = config();
    const owner = { userId: userIdOf(userId) };
    const column = attemptsColumnName(USER_STATE_UID, 'failedAttempts');

    /**
     * The window start this attempt was counted under, `throttled`, `missing` (no state row) or
     * `retry`. The increment is bound to the window it read, so a reset landing between the read
     * and the increment makes it match nothing and the caller reads again.
     */
    const tryReserve = async (): Promise<
      { countedIn: Date | string } | 'throttled' | 'missing' | 'retry'
    > => {
      const now = new Date();
      const since = new Date(now.getTime() - userAttemptWindow * 1000);
      await stateQuery().updateMany({
        where: {
          ...owner,
          $or: [
            { failedAttemptsWindowStartedAt: null },
            { failedAttemptsWindowStartedAt: { $lte: since } },
            { failedAttempts: null },
          ],
        },
        data: { failedAttempts: 0, failedAttemptsWindowStartedAt: now },
      });
      const state = await findState(userId);
      if (!state) {
        return 'missing';
      }
      const windowStartedAt = state.failedAttemptsWindowStartedAt;
      if (!windowStartedAt) {
        return 'throttled';
      }
      const reserved = await strapi.db
        .queryBuilder(USER_STATE_UID)
        .where({
          ...owner,
          failedAttemptsWindowStartedAt: windowStartedAt,
          failedAttempts: { $lt: maxUserAttempts },
        })
        .increment(column, 1)
        .execute<number>();
      if (reserved === 1) {
        return { countedIn: windowStartedAt };
      }
      // The cap is reached, unless the window moved since the read: then try again
      const after = await findState(userId);
      return after &&
        String(after.failedAttemptsWindowStartedAt) !== String(windowStartedAt) &&
        Number(after.failedAttempts ?? 0) < maxUserAttempts
        ? 'retry'
        : 'throttled';
    };

    let countedIn: Date | string | null = null;
    // Bounded: each retry needs a window to have restarted in between, which takes a full window
    for (let tries = 0; tries < 3 && countedIn === null; tries += 1) {
      const outcome = await tryReserve();
      if (outcome === 'missing') {
        await ensureState(userId);
      } else if (outcome === 'throttled') {
        return null;
      } else if (outcome !== 'retry') {
        countedIn = outcome.countedIn;
      }
    }
    if (countedIn === null) {
      return null;
    }
    const windowStartedAt = countedIn;

    let spent = false;
    let settled = false;
    return {
      spend() {
        spent = true;
        // Announced for both kinds: the hub event is what the EE audit log records, and a setup
        // attempt against a pending secret belongs in that trail. It is not emailed either way.
        notify(userId, 'challenge_failed');
      },
      async settle() {
        if (settled) {
          return;
        }
        settled = true;
        if (spent) {
          if (kind === 'challenge') {
            await recordFailureNotice(userId);
          }
          return;
        }
        // Only in the window it was counted in: a refund after the window restarted would lower
        // the new window's count and let a burst past the cap. `> 0` keeps it from going negative.
        await strapi.db
          .queryBuilder(USER_STATE_UID)
          .where({
            ...owner,
            failedAttemptsWindowStartedAt: windowStartedAt,
            failedAttempts: { $gt: 0 },
          })
          .decrement(column, 1)
          .execute();
      },
    };
  };

  /** The notice row of a wrong code. The attempt is already counted, so a failed write costs the
   * account holder a notice, not the caller its response. */
  const recordFailureNotice = async (userId: string): Promise<void> => {
    try {
      await recordEvent(userId, 'challenge_failed');
    } catch (error) {
      strapi.log.error('Failed to record a two-factor challenge_failed event', error);
    }
  };

  return { isAccountThrottled, reserveAttempt };
};

export type MfaAttempts = ReturnType<typeof createMfaAttempts>;
