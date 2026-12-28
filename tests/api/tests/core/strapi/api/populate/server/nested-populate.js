'use strict';

const NODE_UID = 'api::pnode.pnode';

// Taken by the route middleware below, as apps such as LaunchPad do.
const SHARED_POPULATE = {
  next: {
    fields: ['name'],
    sort: ['name:asc'],
    filters: { name: { $startsWith: 'n' } },
    populate: {
      next: {
        populate: {
          next: { populate: { next: { populate: '*' } } },
          holder: { fields: ['name'] },
        },
      },
    },
  },
};
const SHARED_POPULATE_BEFORE = structuredClone(SHARED_POPULATE);

module.exports = {
  bootstrap({ strapi }) {
    strapi.server.routes({
      type: 'content-api',
      routes: [
        {
          method: 'GET',
          path: '/shared-populate-pnodes',
          handler: `${NODE_UID}.find`,
          config: {
            middlewares: [
              async (ctx, next) => {
                ctx.query.populate = SHARED_POPULATE;
                await next();
              },
            ],
          },
        },
      ],
    });
  },

  actions: {
    /** The populate the route middleware takes, and the copy made before any request. */
    sharedPopulate() {
      return { populate: SHARED_POPULATE, before: SHARED_POPULATE_BEFORE };
    },

    sanitizeQuery({ strapi }, { uid, query, auth }) {
      return strapi.contentAPI.sanitize.query(query, strapi.getModel(uid), { auth });
    },
  },
};
