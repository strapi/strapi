'use strict';

/** The email service's `send`, replaced so that no email leaves the server: it keeps the messages. */
const sent = [];

module.exports = {
  bootstrap({ strapi }) {
    strapi.plugin('email').service('email').send = async (message) => {
      sent.push(message);
    };
  },
  actions: {
    /** The messages sent since the previous call. */
    takeSentEmails() {
      return sent.splice(0, sent.length);
    },
  },
};
