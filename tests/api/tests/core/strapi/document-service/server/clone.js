'use strict';

/**
 * The clone test set `api.documents.strictParams` around a clone, in its own process.
 */

module.exports = {
  actions: {
    /** `strapi.documents(uid).clone(params)` with `api.documents.strictParams` on. */
    cloneWithStrictParams({ strapi }, { uid, params }) {
      strapi.config.set('api.documents.strictParams', true);

      return strapi
        .documents(uid)
        .clone(params)
        .finally(() => strapi.config.set('api.documents.strictParams', undefined));
    },
  },
};
