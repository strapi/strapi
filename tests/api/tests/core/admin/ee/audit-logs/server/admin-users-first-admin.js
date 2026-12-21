'use strict';

/**
 * Legacy `user.create` events still being emitted. The account service doesn't wait for them,
 * and the event hub awaits its subscribers, the audit logs one included: at zero, every row they
 * could write is written.
 */
let userCreatesInFlight = 0;

module.exports = {
  bootstrap({ strapi }) {
    const { eventHub } = strapi;
    const { emit } = eventHub;
    eventHub.emit = async (name, ...args) => {
      const isUserCreate = name === 'user.create';
      if (isUserCreate) {
        userCreatesInFlight += 1;
      }
      try {
        await emit.call(eventHub, name, ...args);
      } finally {
        if (isUserCreate) {
          userCreatesInFlight -= 1;
        }
      }
    };
  },

  actions: {
    userCreatesInFlight() {
      return userCreatesInFlight;
    },
  },
};
