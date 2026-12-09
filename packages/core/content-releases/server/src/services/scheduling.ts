import type { Core } from '@strapi/types';

import { errors } from '@strapi/utils';
import { Release } from '../../../shared/contracts/releases';
import { getService, isFailedBeforeUpgrade, lockRelease } from '../utils';
import { OVERDUE_GRACE_PERIOD_MS, RELEASE_MODEL_UID } from '../constants';
import type { ReleaseFailureReason } from '../../../shared/constants';
import { runAsSystem } from '../audit-logs';
import type { RunTotals } from './release-run';

type SweepCandidate = Pick<Release, 'id' | 'name' | 'releasedAt' | 'scheduledAt' | 'status'>;

// What the sweep froze, with the totals it wrote
type FrozenRelease = Release & RunTotals;

// What the sweep freezes: a release whose schedule passed the grace period, or one that failed
// before the upgrade
const getFailureReason = (
  release: Pick<SweepCandidate, 'releasedAt' | 'scheduledAt' | 'status'>,
  overdueBefore: Date
): ReleaseFailureReason | null => {
  if (release.releasedAt) {
    return null;
  }

  if (isFailedBeforeUpgrade(release)) {
    return 'failed_before_upgrade';
  }

  return release.scheduledAt && new Date(release.scheduledAt) < overdueBefore
    ? 'missed_schedule'
    : null;
};

const createSchedulingService = ({ strapi }: { strapi: Core.Strapi }) => {
  const scheduledJobs = new Map<Release['id'], string>();
  let sweepInProgress: Promise<FrozenRelease[]> | null = null;

  const cancel = (releaseId: Release['id']) => {
    const id = String(releaseId); // normalise to match key from set()

    if (scheduledJobs.has(id)) {
      strapi.cron.remove(scheduledJobs.get(id)!);
      scheduledJobs.delete(id);
    }

    return scheduledJobs;
  };

  // What the run the release missed would have sent: a release that froze as done (an empty one)
  // reports success, without telemetry since it published nothing; one that missed its schedule,
  // its failure. A release that failed before the upgrade reported its failure then.
  const reportFrozenRelease = async (release: FrozenRelease) => {
    const releaseService = getService('release', { strapi });

    if (release.status === 'done') {
      await releaseService.reportReleasedRun(release, { trigger: 'sweep' });
    } else if (release.failureReason === 'missed_schedule') {
      const error = new Error(`Release ${release.name} wasn't released at its scheduled time`);
      error.name = 'MissedSchedule';

      await releaseService.reportFailedRun(release, error, { trigger: 'sweep' });
    }
  };

  const sweepOverdueReleases = async (now: Date): Promise<FrozenRelease[]> => {
    if (strapi.db.inTransaction()) {
      throw new Error('The overdue sweep must not run inside a transaction');
    }

    const overdueBefore = new Date(now.getTime() - OVERDUE_GRACE_PERIOD_MS);

    const candidates: Pick<Release, 'id'>[] = await strapi.db.query(RELEASE_MODEL_UID).findMany({
      where: {
        releasedAt: null,
        $or: [{ scheduledAt: { $lt: overdueBefore } }, { status: 'failed' }],
      },
      select: ['id'],
    });

    const frozen: FrozenRelease[] = [];

    for (const { id } of candidates) {
      try {
        const result = await strapi.db.transaction(async (): Promise<FrozenRelease | null> => {
          const locked: SweepCandidate | undefined = await lockRelease(
            id,
            ['id', 'name', 'releasedAt', 'scheduledAt', 'status'],
            { strapi }
          );
          const failureReason = locked && getFailureReason(locked, overdueBefore);

          return failureReason
            ? getService('release', { strapi }).recordMissedRun(id, failureReason)
            : null;
        });

        if (result) {
          // Its job, if one is still armed, has nothing left to run
          cancel(id);
          frozen.push(result);
        }
      } catch (error) {
        strapi.log.error(`[Content Releases] Couldn't freeze overdue release ${id}`, { error });
      }
    }

    for (const release of frozen) {
      try {
        await runAsSystem({ strapi }, 'scheduler', () => reportFrozenRelease(release));
      } catch (error) {
        strapi.log.error(`[Content Releases] Couldn't report frozen release ${release.id}`, {
          error,
        });
      }
    }

    return frozen;
  };

  return {
    // `scheduleDate` is a Date or the ISO string a release row holds in `scheduledAt`: the cron
    // takes both. Without strict types, as on develop.
    async set(
      releaseId: Release['id'],
      scheduleDate: Date | (Core.IsStrict extends true ? string : never)
    ) {
      const id = String(releaseId); // callers pass both numeric (db row) and string (ctx.params) ids

      const release = await strapi.db
        .query(RELEASE_MODEL_UID)
        .findOne({ where: { id: releaseId, releasedAt: null } });

      if (!release) {
        throw new errors.NotFoundError(`No release found for id ${releaseId}`);
      }

      const taskName = `publishRelease_${id}`;

      // Cancel first: strapi.cron.remove(name) stops every job with that name,
      // and Croner also rejects duplicate names if the scheduler assigns them.
      if (scheduledJobs.has(id)) {
        cancel(id);
      }

      strapi.cron.add({
        [taskName]: {
          async task() {
            const releaseService = getService('release', { strapi });

            // The system context attributes this run and its entry.publish/unpublish events to the scheduler.
            await runAsSystem({ strapi }, 'scheduler', () =>
              releaseService.publish(releaseId, { trigger: 'scheduled' })
            );
          },
          options: scheduleDate,
        },
      });

      scheduledJobs.set(id, taskName);

      return scheduledJobs;
    },

    cancel,

    getAll() {
      return scheduledJobs;
    },

    // One sweep at a time on this node; another node's sweep waits on each release's lock
    freezeOverdueReleases({ now = new Date() }: { now?: Date } = {}): Promise<Release[]> {
      if (!sweepInProgress) {
        sweepInProgress = sweepOverdueReleases(now).finally(() => {
          sweepInProgress = null;
        });
      }

      return sweepInProgress;
    },

    /**
     * On bootstrap, arms the jobs of the planned releases, lost when the server stopped. A release
     * whose date passed while it was down, by less than the grace period, runs right away instead:
     * the sweep freezes only older ones. Each instance of a cluster does this; the release lock
     * lets one run it, the others find it already published.
     */
    async syncFromDatabase({ now = new Date() }: { now?: Date } = {}) {
      const releases: Pick<Release, 'id' | 'scheduledAt'>[] = await strapi.db
        .query(RELEASE_MODEL_UID)
        .findMany({
          where: {
            scheduledAt: {
              $gte: new Date(now.getTime() - OVERDUE_GRACE_PERIOD_MS),
            },
            releasedAt: null,
            // A release that failed before the upgrade is frozen by the sweep, never armed.
            // `$ne` alone would drop rows whose status is null.
            $or: [{ status: { $ne: 'failed' } }, { status: null }],
          },
        });

      const overdue = releases.filter(({ scheduledAt }) => new Date(scheduledAt!) < now);

      for (const release of releases.filter((release) => !overdue.includes(release))) {
        const scheduledAt = new Date(release.scheduledAt!);
        const isArmed = await this.set(release.id, scheduledAt).then(
          () => true,
          (error: unknown) => {
            // A release deleted or frozen since the read has nothing left to arm
            if (!(error instanceof errors.NotFoundError)) {
              strapi.log.error(`[Content Releases] Couldn't schedule release ${release.id}`, {
                error,
              });
            }

            return false;
          }
        );

        // Came due while the sync was running: cron never fires a job for a date already past
        if (isArmed && scheduledAt.getTime() <= Date.now()) {
          this.cancel(release.id);
          overdue.push(release);
        }
      }

      // After arming the others, as these runs can take a while
      for (const { id } of overdue) {
        await runAsSystem({ strapi }, 'scheduler', () =>
          getService('release', { strapi }).publish(id, { trigger: 'scheduled' })
        ).catch((error: unknown) => {
          // Another instance ran it, or it was published by hand, since the read
          if (
            error instanceof errors.ValidationError &&
            error.message === 'Release already published'
          ) {
            return;
          }

          strapi.log.error(`[Content Releases] Couldn't run release ${id}`, { error });
        });
      }

      return scheduledJobs;
    },
  };
};

export default createSchedulingService;
