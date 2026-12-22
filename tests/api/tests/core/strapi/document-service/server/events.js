'use strict';

/**
 * The event hub listeners of the events test, in the server: `listen` adds one
 * (`strapi.eventHub.on`), `payloads` returns what it received so far, and `removeAllListeners`
 * is what the test ran after each test.
 */

// Payloads received, by listener
const received = new Map();
let lastListener = 0;

module.exports = {
  actions: {
    /** Listens to `eventName` from now on. Returns the listener's id, for `payloads`. */
    listen({ strapi }, { eventName }) {
      lastListener += 1;
      const payloads = [];
      received.set(lastListener, payloads);

      strapi.eventHub.on(eventName, async (payload) => {
        // As JSON, as it was when it was emitted
        payloads.push(JSON.parse(JSON.stringify(payload)));
      });

      return lastListener;
    },

    payloads(_context, { listener }) {
      return received.get(listener) ?? [];
    },

    removeAllListeners({ strapi }) {
      strapi.eventHub.removeAllListeners();
      received.clear();
    },
  },
};
