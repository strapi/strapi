'use strict';

/**
 * The component rows the delete test reads with knex, as it did in its own process.
 */

module.exports = {
  actions: {
    /** The row of `uid` with this id in its table, under `row`: none when it is gone. */
    async findRow({ strapi }, { uid, id }) {
      const { tableName } = strapi.db.metadata.get(uid);

      return { row: await strapi.db.getConnection(tableName).where({ id }).first() };
    },
  },
};
