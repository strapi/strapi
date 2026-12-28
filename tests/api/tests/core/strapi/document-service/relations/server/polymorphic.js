'use strict';

/**
 * What polymorphic.api-test.ts read with `strapi.db.metadata` and `strapi.db.getConnection()`:
 * query results don't map the morph columns back, and no route exposes join table rows.
 */
module.exports = {
  actions: {
    /** `strapi.db.metadata.get(uid)`: the table, and the morph columns and join tables. */
    metadata({ strapi }, { uid }) {
      const { tableName, attributes } = strapi.db.metadata.get(uid);

      return {
        tableName,
        attributes: Object.fromEntries(
          Object.entries(attributes).map(([name, { morphColumn, joinTable }]) => [
            name,
            { morphColumn, joinTable },
          ])
        ),
      };
    },

    /** `strapi.db.getConnection(table).where(where).first()` */
    first({ strapi }, { table, where }) {
      return strapi.db.getConnection(table).where(where).first();
    },

    /** `strapi.db.getConnection(table).where(where).orderBy(orderBy, 'asc')` */
    select({ strapi }, { table, where, orderBy }) {
      return strapi.db.getConnection(table).where(where).orderBy(orderBy, 'asc');
    },
  },
};
