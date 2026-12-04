'use strict';

const { isSQLQuery, sql } = require('@strapi/database');

module.exports = {
  actions: {
    isSQLQuery({ strapi }, { kind, value, isDate }) {
      switch (kind) {
        case 'query':
          return isSQLQuery(
            strapi.db.queryBuilder('strapi::core-store').select(['id']).where({ id: 1 })
          );
        case 'raw':
          return isSQLQuery(sql`SELECT * FROM ${strapi.db.table('strapi_core_store_settings')}`);
        default:
          // JSON turns a Date into a string: build it again here
          return isSQLQuery(isDate ? new Date(value) : value);
      }
    },
  },
};
