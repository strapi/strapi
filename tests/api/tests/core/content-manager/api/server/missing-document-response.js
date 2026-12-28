'use strict';

/**
 * The document middleware of the missing document test: once armed (`deleteDocumentBefore`), it
 * deletes the document right before the next call of that action on that content type, to
 * simulate a concurrent delete between the existence check and the write.
 */

let trap = null;

module.exports = {
  actions: {
    setup({ strapi }) {
      strapi.documents.use(async (ctx, next) => {
        if (trap !== null && ctx.uid === trap.uid && ctx.action === trap.action) {
          trap = null;
          await strapi.db
            .query(ctx.uid)
            .deleteMany({ where: { documentId: ctx.params.documentId } });
        }

        return next();
      });
    },

    deleteDocumentBefore(_, { uid, action }) {
      trap = { uid, action };
    },

    clearTrap() {
      trap = null;
    },
  },
};
