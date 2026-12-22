'use strict';

/**
 * The AI metadata jobs service, the AI metadata feature turned on, the server's time zone, and a
 * fake `Date` that keeps advancing. Timers stay real, so the database pool and the HTTP stack keep
 * running.
 */

const FakeTimers = require('@sinonjs/fake-timers');

const JOB_UID = 'plugin::upload.ai-metadata-job';

const jobs = (strapi) => strapi.plugin('upload').service('aiMetadataJobs');

let clock = null;

module.exports = {
  bootstrap({ strapi }) {
    // The route answers 404 unless an AI metadata provider is available, which needs a license
    strapi.plugin('upload').service('aiMetadata').isEnabled = async () => true;
  },

  actions: {
    createJob({ strapi }) {
      return jobs(strapi).createJob();
    },

    async updateJob({ strapi }, { jobId, updates }) {
      await jobs(strapi).updateJob(jobId, updates);
    },

    async deleteJobs({ strapi }) {
      await strapi.db.query(JOB_UID).deleteMany({});
    },

    timeZone() {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    },

    setSystemTime(_, { now }) {
      if (clock) {
        clock.setSystemTime(now);
        return;
      }
      clock = FakeTimers.withGlobal(globalThis).install({
        now,
        toFake: ['Date'],
        shouldAdvanceTime: true,
      });
    },

    useRealTimers() {
      clock?.uninstall();
      clock = null;
    },
  },
};
