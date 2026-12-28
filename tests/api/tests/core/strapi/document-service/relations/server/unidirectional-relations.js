'use strict';

/**
 * What unidirectional-relations.api-test.ts read with `strapi.db` in the old suite: the rows of
 * component join tables, which no route exposes, and the inner component's join table names.
 */

const INNER_COMPONENT_UID = 'default.inner';

/**
 * Knex `raw()` result shape:
 * - Postgres: `{ rows }`
 * - MySQL: `[rows, fields]`
 * - SQLite: the row array itself
 *
 * `Array.isArray` is true for the MySQL tuple, so treating every array as rows
 * counts the fields packet as a second row.
 */
const rowsFromRaw = (result) => {
  if (result && Array.isArray(result.rows)) {
    return result.rows;
  }

  if (Array.isArray(result) && Array.isArray(result[0])) {
    return result[0];
  }

  if (Array.isArray(result)) {
    return result;
  }

  return [];
};

module.exports = {
  actions: {
    /** Every row of a table, read with a raw `SELECT *`. */
    async selectAll({ strapi }, { table }) {
      return rowsFromRaw(await strapi.db.connection.raw(`SELECT * FROM ${table}`));
    },

    /** The rows of a table whose `column` is one of `values`. */
    selectWhereIn({ strapi }, { table, column, values }) {
      return strapi.db.connection(table).select('*').whereIn(column, values);
    },

    /** The join table of the inner component's `tags` relation and its target column. */
    innerJoinInfo({ strapi }) {
      const md = strapi.db.metadata.get(INNER_COMPONENT_UID);
      const relation = md.attributes?.tags;
      if (!relation?.joinTable?.name) throw new Error('Inner component join table not found');
      const joinTableName = relation.joinTable.name;
      const targetColumn = relation.joinTable.inverseJoinColumn.name;
      return { joinTableName, targetColumn };
    },
  },
};
