'use strict';

/**
 * The morphToMany join table rows the test reads with knex, as it did in its own process.
 */

module.exports = {
  actions: {
    /** The join table rows of the `attribute` morphToMany relation of the entry `id` of `uid`. */
    morphJoinRows({ strapi }, { uid, attribute, id }) {
      const { joinTable } = strapi.db.metadata.get(uid).attributes[attribute];

      return strapi.db.getConnection(joinTable.name).where({ [joinTable.joinColumn.name]: id });
    },
  },
};
