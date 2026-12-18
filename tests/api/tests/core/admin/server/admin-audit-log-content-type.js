'use strict';

module.exports = {
  actions: {
    isContentTypeRegistered({ strapi }, { uid }) {
      return strapi.contentTypes[uid] !== undefined;
    },

    hasTable({ strapi }, { name }) {
      return strapi.db.getSchemaConnection().hasTable(name);
    },

    persistedTables({ strapi }) {
      return strapi.store.get({ type: 'core', key: 'persisted_tables' });
    },
  },
};
