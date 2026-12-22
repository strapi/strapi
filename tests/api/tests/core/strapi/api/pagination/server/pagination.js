'use strict';

/** The REST pagination config of the running server, read and changed as the old test did. */
module.exports = {
  actions: {
    getConfig({ strapi }, { path }) {
      return strapi.config.get(path);
    },

    setConfig({ strapi }, { path, value }) {
      strapi.config.set(path, value);
    },
  },
};
