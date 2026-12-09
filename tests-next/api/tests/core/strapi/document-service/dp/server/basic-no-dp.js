'use strict';

/**
 * The basic-no-dp test read the methods of `strapi.documents(uid)` in its own process.
 */

module.exports = {
  actions: {
    /** The `typeof` of each publication method of `strapi.documents(uid)`. */
    publicationMethods({ strapi }, { uid }) {
      const documents = strapi.documents(uid);

      return {
        publish: typeof documents.publish,
        unpublish: typeof documents.unpublish,
        discardDraft: typeof documents.discardDraft,
      };
    },
  },
};
