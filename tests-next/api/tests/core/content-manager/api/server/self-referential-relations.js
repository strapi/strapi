'use strict';

/**
 * The join table checks of self-referential-relations.api-test.ts: what the old test read with
 * `strapi.db.metadata` and `strapi.db.getConnection()`. No route exposes join table rows.
 */
module.exports = {
  actions: {
    /** The table of a model and the join tables of its relations (names only). */
    metadata({ strapi }, { uid }) {
      const meta = strapi.db.metadata.get(uid);
      const attributes = {};

      for (const [name, attribute] of Object.entries(meta.attributes)) {
        if (attribute.joinTable) {
          const { name: table, joinColumn, inverseJoinColumn } = attribute.joinTable;
          attributes[name] = {
            joinTable: {
              name: table,
              joinColumn: { name: joinColumn.name },
              inverseJoinColumn: { name: inverseJoinColumn.name },
            },
          };
        }
      }

      return { tableName: meta.tableName, attributes };
    },

    /** `connection.select(columns).from(table).where(where)` */
    select({ strapi }, { table, columns = ['*'], where = {} }) {
      return strapi.db.getConnection().select(columns).from(table).where(where);
    },
  },
};
