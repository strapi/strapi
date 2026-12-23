'use strict';

/**
 * Reads and writes tables with knex for db-reset.api-test.ts, around the database reset
 * (server/db-reset.js) that it tests.
 */

module.exports = {
  actions: {
    /** The rows of each table, by id. */
    async readTables({ strapi }, { tables }) {
      const rows = {};
      for (const table of tables) {
        rows[table] = await strapi.db.connection(table).select('*').orderBy('id');
      }
      return rows;
    },

    async deleteRows({ strapi }, { table, where }) {
      await strapi.db.connection(table).where(where).del();
    },

    /** An insert behind a comment: a statement the reset can't tell the table of. */
    async insertAfterComment({ strapi }, { table, row }) {
      const { sql, bindings } = strapi.db.connection(table).insert(row).toSQL();
      await strapi.db.connection.raw(`/* db-reset test */ ${sql}`, bindings);
    },

    /** An insert with the connection's query listeners off: the reset doesn't see it. */
    async insertUnseen({ strapi }, { table, row }) {
      const { connection } = strapi.db;
      const listeners = connection.listeners('query');
      listeners.forEach((listener) => connection.off('query', listener));
      try {
        await connection(table).insert(row);
      } finally {
        listeners.forEach((listener) => connection.on('query', listener));
      }
    },
  },
};
