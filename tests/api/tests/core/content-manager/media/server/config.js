'use strict';

/**
 * `strapi.config.set()` in the server, for the flags the old tests toggled at runtime
 * (`api.documents.strictRelations`, which the Document Service reads on every write).
 */
module.exports = {
  actions: {
    set({ strapi }, { path, value }) {
      strapi.config.set(path, value);
    },
  },
};
