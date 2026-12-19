'use strict';

module.exports = {
  actions: {
    /**
     * Makes the next `strapi.reload()` a no-op, as a plugin that turned watching off and on
     * again does: the server keeps running after the next Content-Type Builder save.
     */
    skipNextReload({ strapi }) {
      strapi.reload.isWatching = false;
      strapi.reload.isWatching = true;
    },
  },
};
