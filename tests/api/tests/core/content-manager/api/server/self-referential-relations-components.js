'use strict';

/**
 * The join table writes of self-referential-relations-components.api-test.ts: what the old test
 * did with `strapi.db.metadata` and `strapi.db.getConnection()` to reproduce data no route writes.
 */
module.exports = {
  actions: {
    /**
     * Inserts the row `joinId → inverseId` in the join table of `uid.attribute`. `replace` first
     * deletes the rows of `joinId`.
     */
    async insertJoinRow({ strapi }, { uid, attribute, joinId, inverseId, replace = false }) {
      const { joinTable } = strapi.db.metadata.get(uid).attributes[attribute];
      const connection = () => strapi.db.getConnection(joinTable.name);

      if (replace) {
        await connection()
          .where({ [joinTable.joinColumn.name]: joinId })
          .del();
      }

      await connection().insert({
        [joinTable.joinColumn.name]: joinId,
        [joinTable.inverseJoinColumn.name]: inverseId,
      });
    },
  },
};
