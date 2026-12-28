'use strict';

const { serializeError } = require('./scripts');

/** A setup mistake (no such job, no Content Releases), returned as a 400 by the route. */
class ScheduledReleaseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScheduledReleaseError';
  }
}

/**
 * Runs now the job that the scheduler armed for a release (Content Releases, EE), as its cron
 * fires it at the release's date: the task of `strapi.cron`, which publishes the release with
 * `trigger: 'scheduled'` in the scheduler's system context. Nothing of the scheduler is copied:
 * the scheduling service gives the job's name, and `job.invoke()` runs its task.
 *
 * The job is then cancelled, as a one-shot job that ran has nothing left to run.
 *
 * Resolves to the run's outcome. A scheduled run that fails (a blocked release) records its
 * failure, then throws, and the cron only logs that error: it is the outcome here, not an error
 * of the route.
 *
 * @param {import('@strapi/types').Core.Strapi} strapi
 * @param {unknown} releaseId
 * @returns {Promise<{ outcome: 'released' } | { outcome: 'failed', error: object }>}
 */
const runScheduledRelease = async (strapi, releaseId) => {
  if (!(typeof releaseId === 'number' && Number.isInteger(releaseId))) {
    throw new ScheduledReleaseError('Expected { "releaseId": <integer> }');
  }

  const plugin = strapi.plugin('content-releases');
  if (!plugin) {
    throw new ScheduledReleaseError('Content Releases is not loaded in this app');
  }

  // A database reset between tests leaves the scheduler's jobs in memory, and a new release can
  // get the id of one scheduled before the reset: run a job only for a release that is scheduled
  // and hasn't run.
  const release = await strapi.db.query('plugin::content-releases.release').findOne({
    where: { id: releaseId },
    select: ['id', 'scheduledAt', 'releasedAt'],
  });
  const notRunnable =
    (!release && 'no such release') ||
    (release.releasedAt && 'it already ran') ||
    (!release.scheduledAt && 'it is not scheduled');
  if (notRunnable) {
    throw new ScheduledReleaseError(`No scheduled job for release ${releaseId}: ${notRunnable}`);
  }

  const scheduling = plugin.service('scheduling');
  // The scheduling service keys its jobs by the release id as a string
  const jobName = scheduling.getAll().get(String(releaseId));
  const spec = jobName && strapi.cron.jobs.find(({ name }) => name === jobName);
  if (!spec) {
    throw new ScheduledReleaseError(
      `No scheduled job for release ${releaseId}: the scheduler has none armed for it`
    );
  }

  try {
    await spec.job.invoke();
    return { outcome: 'released' };
  } catch (error) {
    const { stack: _stack, ...serialized } = serializeError(error);
    return { outcome: 'failed', error: serialized };
  } finally {
    scheduling.cancel(releaseId);
  }
};

module.exports = { runScheduledRelease, ScheduledReleaseError };
