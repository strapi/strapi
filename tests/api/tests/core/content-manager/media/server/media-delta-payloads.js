'use strict';

/**
 * The raw join rows the old test read and wrote with knex: the morph join table of the files'
 * `related` relation, and the join tables of plain relations. No route exposes them, and the
 * count of physical rows is what the test checks (a populated read hides a phantom row).
 */
module.exports = {
  actions: {
    /** `strapi.db.metadata.get(uid).attributes[attribute]`: the names of its join table. */
    attribute({ strapi }, { uid, attribute }) {
      const { joinTable } = strapi.db.metadata.get(uid).attributes[attribute];
      return {
        joinTable: {
          name: joinTable.name,
          joinColumn: { name: joinTable.joinColumn.name },
          morphColumn: joinTable.morphColumn && {
            idColumn: { name: joinTable.morphColumn.idColumn.name },
            typeColumn: { name: joinTable.morphColumn.typeColumn.name },
          },
        },
      };
    },

    /** `strapi.db.getConnection(table).where(where)`. */
    rows({ strapi }, { table, where }) {
      return strapi.db.getConnection(table).where(where);
    },

    /** `strapi.db.getConnection(table).insert(row)`. */
    async insert({ strapi }, { table, row }) {
      await strapi.db.getConnection(table).insert(row);
    },
  },
};
