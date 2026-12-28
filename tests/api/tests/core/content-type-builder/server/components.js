'use strict';

module.exports = {
  actions: {
    async componentTypes({ strapi }, { uid, attribute }) {
      const tableName = strapi.db.metadata.get(uid).attributes[attribute].joinTable.name;
      return strapi.db.getConnection(tableName).pluck('component_type');
    },

    async relatedTypes({ strapi }) {
      const morphTable = strapi.db.metadata.get('plugin::upload.file').attributes.related.joinTable;
      return strapi.db.getConnection(morphTable.name).pluck(morphTable.morphColumn.typeColumn.name);
    },
  },
};
