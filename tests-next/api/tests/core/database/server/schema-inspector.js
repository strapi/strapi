'use strict';

const { sql } = require('@strapi/database');

const ARTICLE_UID = 'api::inspector-article.inspector-article';
const CATEGORY_UID = 'api::inspector-category.inspector-category';

const inspector = (strapi) => strapi.db.dialect.schemaInspector;

module.exports = {
  actions: {
    /** Table names from the metadata, the way the old test read them. */
    tables({ strapi }) {
      const articleMeta = strapi.db.metadata.get(ARTICLE_UID);
      return {
        articleTable: articleMeta.tableName,
        categoryTable: strapi.db.metadata.get(CATEGORY_UID).tableName,
        linkTable: articleMeta.attributes.category.joinTable.name,
      };
    },

    getSchema({ strapi }) {
      return inspector(strapi).getSchema();
    },

    getForeignKeys({ strapi }, { table }) {
      return inspector(strapi).getForeignKeys(table);
    },

    getIndexes({ strapi }, { table }) {
      return inspector(strapi).getIndexes(table);
    },

    /** Creates two tables with a composite foreign key, inspects them, and drops them. */
    async compositeForeignKeys({ strapi }) {
      const { db } = strapi;
      const parent = 'inspector_composite_parent';
      const child = 'inspector_composite_child';
      const id = (name) => sql.identifier(name);

      const dropTables = async () => {
        await db.execute(sql`drop table if exists ${db.table(child)}`);
        await db.execute(sql`drop table if exists ${db.table(parent)}`);
      };

      await dropTables();

      try {
        await db.execute(
          sql`create table ${db.table(parent)} (${id('a')} integer not null, ${id('b')} integer not null, primary key (${id('a')}, ${id('b')}))`
        );
        await db.execute(
          sql`create table ${db.table(child)} (${id('pa')} integer not null, ${id('pb')} integer not null, constraint ${id(`${child}_pa_pb_foreign`)} foreign key (${id('pa')}, ${id('pb')}) references ${db.table(parent)} (${id('a')}, ${id('b')}))`
        );

        return { parent, fks: await inspector(strapi).getForeignKeys(child) };
      } finally {
        await dropTables();
      }
    },
  },
};
