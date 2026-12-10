'use strict';

/**
 * What the email templates file does in the server and no route reaches: registers the two
 * templates it tests, keeps the options the email provider is given instead of sending anything,
 * and records the log lines of one level. Set in `bootstrap`: the email plugin creates its
 * provider in its own bootstrap, which runs first.
 */

const KEY = 'api-test.reset-password';
const SECRET_KEY = 'api-test.secret-link';

const definition = {
  defaults: {
    subject: 'Reset for {{ user.name }}',
    html: '<p>{{ url }}</p>',
    text: '{{ url }}',
  },
  variables: ['user.name', 'url'],
  description: 'API test template',
};

const secretDefinition = {
  defaults: {
    subject: 'Your link',
    html: '<p><a href="{{ url }}">Open</a></p>',
    text: '{{ url }}',
  },
  variables: [{ name: 'url', secret: true }],
  description: 'API test template with a secret variable',
};

let sent = [];
const recorded = {};
const originals = {};

module.exports = {
  bootstrap({ strapi }) {
    const templates = strapi.plugin('email').service('templates');

    templates.register(KEY, definition);
    templates.register(SECRET_KEY, secretDefinition);

    // The test never reaches a real mail provider
    strapi.plugin('email').provider = {
      async send(options) {
        sent.push(options);
      },
    };
  },

  actions: {
    /** The options the provider was given since the last `reset` */
    sent() {
      return sent;
    },
    reset() {
      sent = [];
    },
    /** From now on, the lines logged at `level` are kept (and still logged) */
    recordLog({ strapi }, { level }) {
      originals[level] = originals[level] ?? strapi.log[level];
      recorded[level] = [];
      strapi.log[level] = (...args) => {
        recorded[level].push(args[0]);

        return originals[level].apply(strapi.log, args);
      };
    },
    /** Puts the logger back and answers the lines kept at `level` */
    releaseLog({ strapi }, { level }) {
      strapi.log[level] = originals[level];
      delete originals[level];

      return recorded[level];
    },
  },
};
