'use strict';

const path = require('node:path');

/**
 * What clone-nested-relation-operations.api-test.ts did with the Strapi of its process: read the
 * columns that store a component's inline relations (`useJoinTable: false`, morphToOne) with
 * `strapi.db.metadata` and the knex connection, and call the deferred relation copies of the
 * Document Service clone. No route exposes them, and @strapi/core exports none of its files.
 */
const cloneRelations = require(
  path.join(
    path.dirname(require.resolve('@strapi/core/package.json')),
    'dist/services/document-service/utils/clone-relations.js'
  )
);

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

    /** `strapi.db.connection(table).max({ maxId: 'id' }).first()` */
    maxId({ strapi }, { table }) {
      return strapi.db.connection(table).max({ maxId: 'id' }).first();
    },

    /** `applyDeferredCloneRelationCopies(strapi, ...args)` */
    applyDeferredCloneRelationCopies({ strapi }, args) {
      return cloneRelations.applyDeferredCloneRelationCopies(strapi, ...args);
    },
  },
};
