'use strict';

/**
 * What shared-component-relations.api-test.ts did with `strapi.db` in the old suite: the rows of
 * the link component's join table (no route exposes them), and the SQL a Document Service call
 * runs (the connection's `query` event).
 */

const LINK_UID = 'default.link';

const getLinkJoinTable = (strapi) => {
  const { joinTable } = strapi.db.metadata.get(LINK_UID).attributes.target;
  return {
    name: joinTable.name,
    linkColumn: joinTable.joinColumn.name,
    targetColumn: joinTable.inverseJoinColumn.name,
  };
};

module.exports = {
  actions: {
    /** The ids of the links whose join table row points at this target id. */
    async linksTargeting({ strapi }, { targetId }) {
      const { name, linkColumn, targetColumn } = getLinkJoinTable(strapi);
      const rows = await strapi.db
        .connection(name)
        .select(linkColumn)
        .where(targetColumn, targetId);
      return rows.map((row) => row[linkColumn]);
    },

    /**
     * Leave a single relation row for this link, pointing at one target version.
     * Creating against a published document also stores a draft row; discard must see
     * a published-only row.
     */
    async pointLinkOnlyAt({ strapi }, { linkId, targetId }) {
      const { name, linkColumn, targetColumn } = getLinkJoinTable(strapi);
      const rows = await strapi.db.connection(name).select('*').where(linkColumn, linkId);

      if (rows.length === 0) {
        throw new Error(`no link rows for ${linkId}`);
      }

      await strapi.db
        .connection(name)
        .where(linkColumn, linkId)
        .whereNot(targetColumn, targetId)
        .del();

      const remaining = await strapi.db.connection(name).select('*').where(linkColumn, linkId);

      if (remaining.length === 1 && remaining[0][targetColumn] === targetId) {
        return;
      }

      if (remaining.length !== 0) {
        throw new Error(`expected one remaining link row for ${linkId}, found ${remaining.length}`);
      }

      const template = { ...rows[0] };
      delete template.id;
      await strapi.db.connection(name).insert({ ...template, [targetColumn]: targetId });
    },

    /** Runs `strapi.documents(uid)[method](params)` and returns the SQL of every query it issued. */
    async captureQueries({ strapi }, { uid, method, params }) {
      const queries = [];
      const onQuery = (query) => queries.push(query.sql);

      strapi.db.connection.on('query', onQuery);
      try {
        await strapi.documents(uid)[method](params);
      } finally {
        strapi.db.connection.removeListener('query', onQuery);
      }

      return queries;
    },
  },
};
