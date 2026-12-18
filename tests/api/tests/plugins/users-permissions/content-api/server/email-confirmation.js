'use strict';

/**
 * The email service's `send`, replaced so that no email leaves the server. `failNextSend` makes
 * the next call reject, like a provider that can't reach its SMTP server.
 */
const failures = [];

module.exports = {
  bootstrap({ strapi }) {
    strapi.plugin('email').service('email').send = async () => {
      const message = failures.shift();
      if (message) {
        throw new Error(message);
      }
    };
  },
  actions: {
    failNextSend(_context, { message }) {
      failures.push(message);
    },
  },
};
