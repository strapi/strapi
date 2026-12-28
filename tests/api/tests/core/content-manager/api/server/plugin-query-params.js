'use strict';

/**
 * Stands in for a plugin that reads its own param from the request: a document middleware that
 * records `<action>:<space>` for each document service call of the given content type made by a
 * request with a `space` query param.
 */

const seenByPlugin = [];

module.exports = {
  actions: {
    setup({ strapi }, { uid }) {
      strapi.documents.use(async (ctx, next) => {
        const space = strapi.requestContext.get()?.query?.space;

        if (ctx.uid === uid && space) {
          seenByPlugin.push(`${ctx.action}:${space}`);
        }

        return next();
      });
    },

    seenByPlugin() {
      return seenByPlugin;
    },
  },
};
