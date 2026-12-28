'use strict';

const LEGACY_EVENTS = new Set(['user.create', 'user.update', 'user.delete']);

/**
 * Legacy account events still being emitted. The account service doesn't wait for them, and the
 * event hub awaits its subscribers, the audit logs one included: at zero, every row they could
 * write is written.
 */
let legacyEventsInFlight = 0;

/** forgot-password requests still being handled: the controller answers without waiting. */
let forgotPasswordsInFlight = 0;

/** The `user.update` payloads seen while watching, or null when not watching. */
let userUpdates = null;
let stopWatching = null;

module.exports = {
  bootstrap({ strapi }) {
    // forgot-password sends its email without waiting for it: none leaves the server.
    strapi.plugin('email').service('email').sendTemplatedEmail = async () => {};

    const auth = strapi.service('admin::auth');
    const { forgotPassword } = auth;
    auth.forgotPassword = async (...args) => {
      forgotPasswordsInFlight += 1;
      try {
        await forgotPassword.apply(auth, args);
      } finally {
        forgotPasswordsInFlight -= 1;
      }
    };

    const { eventHub } = strapi;
    const { emit } = eventHub;
    eventHub.emit = async (name, ...args) => {
      const isLegacy = LEGACY_EVENTS.has(name);
      if (isLegacy) {
        legacyEventsInFlight += 1;
      }
      try {
        await emit.call(eventHub, name, ...args);
      } finally {
        if (isLegacy) {
          legacyEventsInFlight -= 1;
        }
      }
    };
  },

  actions: {
    legacyEventsInFlight() {
      return legacyEventsInFlight;
    },

    forgotPasswordsInFlight() {
      return forgotPasswordsInFlight;
    },

    watchUserUpdates({ strapi }) {
      stopWatching?.();
      userUpdates = [];
      stopWatching = strapi.eventHub.on('user.update', (payload) => {
        userUpdates.push(payload);
      });
    },

    userUpdatesSeen() {
      return userUpdates;
    },

    stopWatchingUserUpdates() {
      stopWatching?.();
      stopWatching = null;
      userUpdates = null;
    },
  },
};
