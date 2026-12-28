'use strict';

const RENAME_MIGRATIONS = ['plugin::content-type-builder', 'renameMigrations', 'attributes'];

const select = (strapi, table, where) => {
  const query = strapi.db.connection(table);
  return where ? query.where(where) : query;
};

module.exports = {
  actions: {
    migrationsDir({ strapi }) {
      return strapi.db.config.settings.migrations.dir;
    },

    hasColumn({ strapi }, { uid, column }) {
      const { tableName } = strapi.db.metadata.get(uid);
      return strapi.db.connection.schema.hasColumn(tableName, column);
    },

    hasTable({ strapi }, { table }) {
      return strapi.db.connection.schema.hasTable(table);
    },

    joinTable({ strapi }, { uid, attribute }) {
      return strapi.db.metadata.get(uid).attributes[attribute].joinTable.name;
    },

    count({ strapi }, { table, where }) {
      return select(strapi, table, where).count();
    },

    rows({ strapi }, { table, where }) {
      return select(strapi, table, where).select('*');
    },

    contentType({ strapi }, { uid }) {
      const { options, attributes } = strapi.contentTypes[uid];
      return { options, attributes };
    },

    setRenameMigrations({ strapi }, { attributes }) {
      strapi.config.set(RENAME_MIGRATIONS, attributes);
    },

    async renameField({ strapi }, { uid, oldName, newName }) {
      strapi.reload.isWatching = false;
      try {
        await strapi
          .plugin('content-type-builder')
          .service('schema')
          .renameAttribute(uid, oldName, newName);
      } catch (error) {
        strapi.reload.resumeWatching();
        throw error;
      }
      setImmediate(() => strapi.reload());
    },
  },
};
