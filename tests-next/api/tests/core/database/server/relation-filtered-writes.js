'use strict';

const slotTable = (strapi, uid) => strapi.db.metadata.get(uid).tableName;

/** The query builder of a request: `init(params)`, then each `[method, ...args]` of the chain. */
const build = (strapi, { uid, init, chain = [] }) =>
  chain.reduce(
    (qb, [method, ...args]) => qb[method](...args),
    strapi.db.queryBuilder(uid).init(init ?? {})
  );

module.exports = {
  actions: {
    async write({ strapi }, request) {
      await build(strapi, request).execute();
    },

    // Same write, inside a `strapi.db.transaction` block (what holds a row lock)
    async writeInTransaction({ strapi }, request) {
      await strapi.db.transaction(async () => {
        await build(strapi, request).execute();
      });
    },

    // Same write on an explicit knex transaction that is rolled back. Returns the rows as the
    // transaction saw them before the rollback, so a test can tell a write that did nothing.
    async writeAndRollback({ strapi }, request) {
      const trx = await strapi.db.connection.transaction();

      try {
        await build(strapi, request).transacting(trx).execute();

        const rows = await trx(slotTable(strapi, request.uid))
          .select('title', 'views')
          .orderBy('title');

        return rows;
      } finally {
        await trx.rollback();
      }
    },

    // A select that sorts on a relation (a deep sort) with `.transacting(trx)`, after a write in
    // `trx`. Returns the titles in the order the transaction sees, then rolls back.
    async deepSortInTransaction({ strapi }, { articleUid, categoryUid, mode }) {
      const trx = await strapi.db.connection.transaction();

      try {
        await strapi.db
          .queryBuilder(categoryUid)
          .update({ name: 'Z' })
          .where({ name: 'A' })
          .transacting(trx)
          .execute();

        const select = strapi.db
          .queryBuilder(articleUid)
          .select(['title'])
          .orderBy({ category: { name: 'asc' } })
          .transacting(trx);

        if (mode === 'stream') {
          const titles = [];

          for await (const row of select.stream()) {
            titles.push(row.title);
          }

          return titles;
        }

        return (await select.execute()).map((row) => row.title);
      } finally {
        await trx.rollback();
      }
    },

    // The `unique: true` of an attribute creates no index, so a test that needs one adds it
    async addUniqueIndex({ strapi }, { uid, column }) {
      const table = slotTable(strapi, uid);

      await strapi.db.connection.schema.alterTable(table, (t) => {
        t.unique([column]);
      });
    },
  },
};
