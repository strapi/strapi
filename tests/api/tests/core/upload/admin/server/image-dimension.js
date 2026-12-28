'use strict';

/** The upload security config, read on each upload: changed without a restart. */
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
