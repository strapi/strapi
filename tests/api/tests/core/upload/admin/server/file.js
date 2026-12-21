'use strict';

/** The upload security config, read on each upload: changed without a restart. */
module.exports = {
  actions: {
    setConfig({ strapi }, { path, value }) {
      strapi.config.set(path, value);
    },
  },
};
