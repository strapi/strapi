'use strict';

/**
 * What clone-relation-operations.api-test.ts read with `strapi.db.metadata` and the knex
 * connection: the columns that store an inline relation (`useJoinTable: false`, morphToOne) and
 * their values in a row. No route exposes them.
 */

const columnNames = (attribute) => ({
  ...(attribute.joinColumn && { joinColumn: { name: attribute.joinColumn.name } }),
  ...(attribute.morphColumn && {
    morphColumn: {
      idColumn: { name: attribute.morphColumn.idColumn.name },
      typeColumn: { name: attribute.morphColumn.typeColumn.name },
    },
  }),
});

module.exports = {
  actions: {
    /** `strapi.db.metadata.get(uid)`: its table, and the join and morph columns of its relations. */
    metadata({ strapi }, { uid }) {
      const meta = strapi.db.metadata.get(uid);
      const attributes = {};

      for (const [name, attribute] of Object.entries(meta.attributes)) {
        if (attribute.joinColumn || attribute.morphColumn) {
          attributes[name] = columnNames(attribute);
        }
      }

      return { tableName: meta.tableName, attributes };
    },

    /** `strapi.db.connection(table).where({ id }).select(columns).first()` */
    row({ strapi }, { table, id, columns }) {
      return strapi.db.connection(table).where({ id }).select(columns).first();
    },
  },
};
