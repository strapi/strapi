'use strict';

module.exports = {
  actions: {
    /** The upload security and the REST query params are read from the config on each request. */
    setConfig({ strapi }, { path, value }) {
      strapi.config.set(path, value);
    },
  },
};
