'use strict';

/**
 * `strapi.db.query(uid).attachRelations(id, data)` for many-relations-update.api-test.ts: the
 * repository method that test exercises has no route, and `queryDb` does not allow it.
 */
module.exports = {
  actions: {
    async attachRelations({ strapi }, { uid, id, data }) {
      await strapi.db.query(uid).attachRelations(id, data);
      return null;
    },
  },
};
