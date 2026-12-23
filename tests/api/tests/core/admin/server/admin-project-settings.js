'use strict';

/** The upload security config, read on each upload: changed without a restart. */
module.exports = {
  actions: {
    // JSON drops an undefined value: `{ value }` is `{}` when the config is not set
    getConfig({ strapi }, { path }) {
      return { value: strapi.config.get(path) };
    },
    setConfig({ strapi }, { path, value }) {
      strapi.config.set(path, value);
    },
  },
};
