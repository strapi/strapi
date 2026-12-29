'use strict';

/**
 * `strapi.sessionManager(origin)` builds a new origin manager on every call, so the next revoke is
 * made to fail on their shared prototype, and only once.
 */
module.exports = {
  actions: {
    failNextRevoke({ strapi }) {
      const prototype = Object.getPrototypeOf(strapi.sessionManager('admin'));
      const original = prototype.invalidateRefreshToken;

      prototype.invalidateRefreshToken = async function failingRevoke() {
        prototype.invalidateRefreshToken = original;
        throw new Error('Simulated revoke failure');
      };

      return true;
    },
  },
};
