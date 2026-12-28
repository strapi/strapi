'use strict';

/**
 * Freezes `Date` in the server, as the old suite's `jest.useFakeTimers()` + `jest.setSystemTime()`
 * froze it for the Strapi of its process: `new Date()` and `Date.now()` return the set time until
 * the next `setSystemTime`. Timers stay real, so the database pools and the cron keep running.
 */

const FakeTimers = require('@sinonjs/fake-timers');

let clock = null;

module.exports = {
  actions: {
    setSystemTime(_, { now }) {
      if (clock) {
        clock.setSystemTime(now);
        return;
      }
      clock = FakeTimers.withGlobal(globalThis).install({ now, toFake: ['Date'] });
    },

    useRealTime() {
      clock?.uninstall();
      clock = null;
    },
  },
};
