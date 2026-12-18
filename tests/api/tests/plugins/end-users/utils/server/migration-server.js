'use strict';

/**
 * What the migration suites read and call in the server and no route reaches: the plugin's store,
 * a service of a plugin, the content types a plugin registered, and the environment the
 * migration's file plan looks at.
 */

const store = (strapi, { type = 'plugin', name = 'end-users' } = {}) =>
  strapi.store({ type, name });

module.exports = {
  actions: {
    storeGet({ strapi }, { key, ...scope }) {
      return store(strapi, scope).get({ key });
    },

    async storeSet({ strapi }, { key, value, ...scope }) {
      await store(strapi, scope).set({ key, value });
    },

    /**
     * `strapi.plugin(plugin).service(service)[method](...args)`, or `strapi.service(service)` when
     * no plugin is given (`admin::encryption`). The result goes back as JSON.
     */
    async callService({ strapi }, { plugin, service, method, args = [] }) {
      const target = plugin ? strapi.plugin(plugin).service(service) : strapi.service(service);

      return (await target[method](...args)) ?? null;
    },

    /** The uids of the content types that start with the prefix: what the plugin has registered */
    contentTypeUids({ strapi }, { prefix }) {
      return Object.keys(strapi.contentTypes).filter((uid) => uid.startsWith(prefix));
    },

    /**
     * Changes what the file plan reads (`NODE_ENV` and the `autoReload` setting) and gives back
     * what they were, to hand to `restoreEnvironment`.
     */
    setEnvironment({ strapi }, { nodeEnv, autoReload }) {
      const previous = {
        nodeEnv: process.env.NODE_ENV ?? null,
        autoReload: strapi.config.get('autoReload'),
      };

      if (nodeEnv !== undefined) {
        process.env.NODE_ENV = nodeEnv;
      }

      if (autoReload !== undefined) {
        strapi.config.set('autoReload', autoReload);
      }

      return previous;
    },

    restoreEnvironment({ strapi }, { nodeEnv, autoReload }) {
      if (nodeEnv === null) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = nodeEnv;
      }

      strapi.config.set('autoReload', autoReload);
    },
  },
};
