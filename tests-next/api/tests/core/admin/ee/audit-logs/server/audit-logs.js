'use strict';

/**
 * Run in the server through the test plugin's routes, which are content API routes: nothing
 * here writes an audit row.
 */

/** The webhook runner's `run`, replaced by a stub until restored, and the stub's calls. */
let originalRun = null;
let runCalls = 0;

/**
 * Titles of the entries whose `entry.create` every subscriber has handled, the audit logs one
 * included: the event hub awaits its subscribers in turn.
 */
const createdEntries = [];

module.exports = {
  bootstrap({ strapi }) {
    const { eventHub } = strapi;
    const { emit } = eventHub;
    eventHub.emit = async (name, ...args) => {
      try {
        await emit.call(eventHub, name, ...args);
      } finally {
        if (name === 'entry.create') {
          createdEntries.push(args[0]?.entry?.title ?? null);
        }
      }
    };
  },

  actions: {
    async createWebhook({ strapi }, webhook) {
      const { id } = await strapi.get('webhookStore').createWebhook(webhook);
      return { id };
    },

    stubWebhookRunner({ strapi }) {
      const runner = strapi.get('webhookRunner');
      originalRun = runner.run;
      runCalls = 0;
      runner.run = async () => {
        runCalls += 1;
        return { statusCode: 200, message: 'ok' };
      };
    },

    webhookRunnerCalls() {
      return runCalls;
    },

    restoreWebhookRunner({ strapi }) {
      if (originalRun) {
        strapi.get('webhookRunner').run = originalRun;
        originalRun = null;
      }
    },

    createdEntries() {
      return createdEntries;
    },

    async emitEvent({ strapi }, { name, payload }) {
      // Outside any request context, like an emit from a cron job or a plugin's bootstrap.
      await strapi.requestContext.run(undefined, () => strapi.eventHub.emit(name, payload));
    },

    setExportMaxRows({ strapi }, maxRows) {
      strapi.config.set('admin.auditLogs.exportMaxRows', maxRows);
    },

    resetExportMaxRows({ strapi }) {
      strapi.config.set('admin.auditLogs.exportMaxRows', undefined);
    },
  },
};
