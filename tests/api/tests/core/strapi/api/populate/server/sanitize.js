'use strict';

/** The populate of the last Document Service call, once `capturePopulate` has run. */
let populate = {};

module.exports = {
  actions: {
    capturePopulate({ strapi }) {
      populate = {};
      strapi.documents.use((ctx, next) => {
        populate = ctx.params?.populate;
        return next();
      });
    },

    capturedPopulate() {
      return populate;
    },
  },
};
