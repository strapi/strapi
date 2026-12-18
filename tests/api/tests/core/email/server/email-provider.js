'use strict';

/**
 * Replaces the email provider so no email is sent, and records the options it gets. Set in
 * `bootstrap`: the email plugin creates its provider in its own bootstrap, which runs first.
 */

let calls = [];

module.exports = {
  bootstrap({ strapi }) {
    strapi.plugin('email').provider = {
      async send(options) {
        calls.push(options);
      },
    };
  },

  actions: {
    reset() {
      calls = [];
    },
    calls() {
      return calls;
    },
  },
};
