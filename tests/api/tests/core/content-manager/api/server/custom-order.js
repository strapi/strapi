'use strict';

/**
 * What the custom order test did with the Strapi of its process and the data routes don't
 * cover: the document service `clone`, and the custom order service.
 */
module.exports = {
  actions: {
    clone({ strapi }, { uid, params }) {
      return strapi.documents(uid).clone(params);
    },

    async assignMissingPositions({ strapi }, { uid }) {
      await strapi.service('plugin::content-manager.custom-order').assignMissingPositions(uid);
    },
  },
};
