'use strict';

/**
 * Gives every row of a content type the same `created_at`, through the knex connection as the
 * old test did (`strapi.db.connection(tableName).update(...)`). Returns the number of rows
 * updated.
 */
module.exports = {
  actions: {
    async setCreatedAt({ strapi }, { uid, createdAt }) {
      const { tableName } = strapi.db.metadata.get(uid);

      return strapi.db.connection(tableName).update({ created_at: createdAt });
    },
  },
};
