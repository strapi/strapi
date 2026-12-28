'use strict';

/**
 * Captures the `workflow.update` events the review-workflows service emits. Audit logs only store
 * the events of admin requests, and a seed is not one.
 */

const updates = [];

module.exports = {
  bootstrap({ strapi }) {
    strapi.eventHub.subscribe((name, payload) => {
      if (name === 'workflow.update') {
        updates.push(payload);
      }
    });
  },
  actions: {
    /** The `changes` of the updates of a workflow, emitted since the server started. */
    workflowChanges(_context, { workflowId }) {
      return updates
        .filter((update) => update.workflowId === workflowId)
        .map((update) => update.changes);
    },
  },
};
