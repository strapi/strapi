'use strict';

/**
 * A completion signal for the audit logs. The event hub awaits its subscribers in order, and a
 * subscriber added now runs after the audit logs one: once it has seen an `entry.create` of the
 * watched content type, the audit row of that event is written.
 */

let unsubscribe = null;
let seen = 0;

module.exports = {
  actions: {
    watchEntryCreate({ strapi }, { uid }) {
      unsubscribe?.();
      seen = 0;
      unsubscribe = strapi.eventHub.subscribe(async (name, ...args) => {
        if (name === 'entry.create' && args[0]?.uid === uid) {
          seen += 1;
        }
      });
    },

    entryCreatesSeen() {
      return seen;
    },

    stopWatching() {
      unsubscribe?.();
      unsubscribe = null;
    },
  },
};
