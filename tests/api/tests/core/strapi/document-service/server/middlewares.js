'use strict';

/**
 * The document service middleware the middlewares test added in its own process.
 */

module.exports = {
  actions: {
    /** `strapi.documents.use`: findMany only returns the article titled Article1-Draft-EN. */
    addFilters({ strapi }) {
      strapi.documents.use((ctx, next) => {
        if (ctx.action === 'findMany') {
          ctx.params.filters = { title: 'Article1-Draft-EN' };
        }

        return next();
      });
    },
  },
};
