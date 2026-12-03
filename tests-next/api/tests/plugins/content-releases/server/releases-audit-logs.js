'use strict';

/**
 * What the releases audit logs test did with the Strapi of its process: a document middleware that
 * makes chosen publishes fail, one-shot failures of release action queries, the cron jobs, and the
 * scheduling service. These run through the test plugin's content API routes, so audit logs skip
 * them like any call without an admin request.
 */

const { errors } = require('@strapi/utils');

const ACTION_UID = 'plugin::content-releases.release-action';

// Publishing one of these documents throws, through the document middleware set up in `setup`
const documentIdsFailingToPublish = new Set();
let unsubscribeQueryFailure = null;

module.exports = {
  actions: {
    setup({ strapi }) {
      strapi.cron.remove('content-releases::freezeOverdueReleases');

      strapi.documents.use((ctx, next) => {
        if (ctx.action === 'publish' && documentIdsFailingToPublish.has(ctx.params?.documentId)) {
          throw new errors.ValidationError('Test-only publish failure');
        }

        return next();
      });
    },

    failPublish(_, { documentId }) {
      documentIdsFailingToPublish.add(documentId);
    },

    stopFailingPublish(_, { documentId }) {
      documentIdsFailingToPublish.delete(documentId);
    },

    clearPublishFailures() {
      documentIdsFailingToPublish.clear();
    },

    /** The next release action query of this lifecycle (`beforeUpdateMany`, `beforeCount`) throws. */
    failNextActionQuery({ strapi }, { lifecycle, message }) {
      let armed = true;
      unsubscribeQueryFailure?.();
      unsubscribeQueryFailure = strapi.db.lifecycles.subscribe({
        models: [ACTION_UID],
        [lifecycle]() {
          if (armed) {
            armed = false;
            throw new Error(message);
          }
        },
      });
    },

    stopFailingActionQueries() {
      unsubscribeQueryFailure?.();
      unsubscribeQueryFailure = null;
    },

    hasCronJob({ strapi }, { name }) {
      return strapi.cron.jobs.some((jobSpec) => jobSpec.name === name);
    },

    /** Runs a cron job now: `{ found: false }` when there is no job of that name. */
    async invokeCronJob({ strapi }, { name }) {
      const spec = strapi.cron.jobs.find((jobSpec) => jobSpec.name === name);
      if (!spec) {
        return { found: false };
      }
      await spec.job.invoke();
      return { found: true };
    },

    async freezeOverdueReleases({ strapi }) {
      await strapi.plugin('content-releases').service('scheduling').freezeOverdueReleases();
    },
  },
};
