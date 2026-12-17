import type { Data } from '@strapi/types';
import {
  CHALLENGE_UID,
  EVENT_UID,
  FACTOR_UID,
  RECOVERY_CODE_UID,
  STEP_UP_UID,
  TRUSTED_DEVICE_UID,
  USER_STATE_UID,
} from '../mfa/models';
import type { MfaContext } from './mfa-context';
import type { MfaEnforcementModule } from './mfa-enforcement';
import { userIdOf } from './mfa-types';

/** Boot-time housekeeping and the daily sweep. Nothing reads on any of it for correctness. */
export const createMfaMaintenance = (
  {
    strapi,
    isEnabled,
    canEncryptSecrets,
    userQuery,
    mfaQuery,
    factorQuery,
    challengeQuery,
  }: Pick<
    MfaContext,
    | 'strapi'
    | 'isEnabled'
    | 'canEncryptSecrets'
    | 'userQuery'
    | 'mfaQuery'
    | 'factorQuery'
    | 'challengeQuery'
  >,
  deps: Pick<MfaEnforcementModule, 'syncFeatureState'> & {
    stepUp: { sweepExpiredStepUps: () => Promise<unknown> };
    trustedDevices: { sweepExpiredTrustedDevices: () => Promise<unknown> };
    passkeys: { warnIfPasskeysMisconfigured: () => Promise<unknown> };
  }
) => {
  const { syncFeatureState, stepUp, trustedDevices, passkeys } = deps;

  /**
   * Boot-time repair. The foreign keys remove a deleted user's rows; this covers a database where
   * they did not fire. And credentials that only make sense beside an active factor (recovery
   * codes, trusted devices, pending challenges) are removed for accounts that have none, so an
   * earlier enrolment's leftovers are never honoured. Events are kept for any existing user: they
   * are the notice history, not a credential.
   */
  const reconcileOrphanedRows = async (): Promise<number> => {
    const users = (await userQuery().findMany({ select: ['id'] })) as Array<{ id: Data.ID }>;
    const allIds = users.map((user) => userIdOf(user.id));

    // `$notIn: []` is not something to trust every dialect with; no ids means every row goes.
    const notIn = (ids: number[]) => (ids.length > 0 ? { userId: { $notIn: ids } } : {});

    let removed = 0;
    // Deleted users first, so a factor of theirs does not count as an enrolment below
    for (const uid of [FACTOR_UID, USER_STATE_UID, EVENT_UID, STEP_UP_UID]) {
      const result = await mfaQuery(uid).deleteMany({ where: notIn(allIds) });
      removed += result?.count ?? 0;
    }

    const activeFactors = (await factorQuery().findMany({
      where: { status: 'active' },
      select: ['userId'],
    })) as Array<{ userId: Data.ID }>;
    const enrolledIds = Array.from(new Set(activeFactors.map((factor) => userIdOf(factor.userId))));
    for (const uid of [RECOVERY_CODE_UID, CHALLENGE_UID, TRUSTED_DEVICE_UID]) {
      const result = await mfaQuery(uid).deleteMany({ where: notIn(enrolledIds) });
      removed += result?.count ?? 0;
    }

    return removed;
  };

  /**
   * Housekeeping: expired challenges are already rejected on read, so nothing depends on this
   * running. The DELETE is unbounded by choice -- `createChallenge` is throttled and rate limited,
   * so the expired set stays small.
   */
  const sweepExpiredChallenges = async (): Promise<number> => {
    const result = await challengeQuery().deleteMany({
      where: { expiresAt: { $lt: new Date() } },
    });

    return result?.count ?? 0;
  };

  const warnOnFailure = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      strapi.log.warn(
        `Could not ${what}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  /**
   * Boot-time housekeeping, called from the admin bootstrap. None of it may stop the admin from
   * booting: expired and orphaned rows are already refused on read.
   */
  const bootstrap = async (): Promise<void> => {
    // In every state of the flag: the boot that turns it back on needs to know it was off
    await warnOnFailure('record the two-factor feature state', syncFeatureState);

    if (!isEnabled()) {
      return;
    }

    if (!canEncryptSecrets()) {
      strapi.log.error(
        'Admin two-factor authentication is enabled but the admin encryption key (admin.secrets.encryptionKey, usually ENCRYPTION_KEY) is not configured, so nobody can set it up. Set the key and restart.'
      );
    }

    const sweep = () =>
      warnOnFailure(
        'sweep expired two-factor challenges, step-ups or trusted devices',
        async () => {
          await sweepExpiredChallenges();
          await stepUp.sweepExpiredStepUps();
          await trustedDevices.sweepExpiredTrustedDevices();
        }
      );

    await sweep();
    strapi.cron.add({ sweepExpiredMfaRows: { task: sweep, options: '0 30 3 * * *' } });

    // Boot only: rows lose their owner's enrolment only through a schema change, which restarts
    await warnOnFailure('reconcile two-factor rows with admin users', async () => {
      const removed = await reconcileOrphanedRows();
      if (removed > 0) {
        strapi.log.warn(
          `Removed ${removed} two-factor rows belonging to deleted or unenrolled admin users.`
        );
      }
    });

    // In the startup log, where an operator looks, rather than as silently hidden passkey surfaces
    await warnOnFailure(
      'check the passkey relying-party configuration',
      passkeys.warnIfPasskeysMisconfigured
    );
  };

  return { bootstrap, reconcileOrphanedRows, sweepExpiredChallenges };
};

export type MfaMaintenance = ReturnType<typeof createMfaMaintenance>;
