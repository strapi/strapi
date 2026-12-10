'use strict';

/**
 * Every email the app sends is kept here instead of leaving the server, so a test can read what
 * the end-users engine sent (`sentEmails()` in `../setup-end-users-app.ts`). Installed in
 * `bootstrap`: the email plugin creates its provider in its own bootstrap, which runs first.
 */

const sent = [];

module.exports = {
  bootstrap({ strapi }) {
    strapi.plugin('email').provider = {
      async send({ to, subject, html, text }) {
        sent.push({ to, subject, html, text });
      },
    };
  },

  actions: {
    sent() {
      return sent;
    },
    clear() {
      sent.length = 0;
    },
  },
};
