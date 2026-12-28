'use strict';

const NOTE_UID = 'api::morph-note.morph-note';
const REMARK_UID = 'api::morph-remark.morph-remark';

/** The subscription of `subscribeRemarkReowner`, until `unsubscribe`. */
let unsubscribeReowner;

/**
 * What morph-inverse-publish.api-test.ts did with `strapi.db.metadata`,
 * `strapi.db.getConnection()` and `strapi.db.lifecycles`: query results don't map the morph
 * columns back, so the test reads the raw rows.
 */
module.exports = {
  actions: {
    /** `strapi.db.metadata.get(uid)`: the table, and the morph columns of its relations. */
    metadata({ strapi }, { uid }) {
      const { tableName, attributes } = strapi.db.metadata.get(uid);

      return {
        tableName,
        attributes: Object.fromEntries(
          Object.entries(attributes).map(([name, { morphColumn }]) => [name, { morphColumn }])
        ),
      };
    },

    /** `strapi.db.getConnection(table).select('*')`, then `.where(where)` and `.orderBy(orderBy)` when given. */
    select({ strapi }, { table, where, orderBy }) {
      let query = strapi.db.getConnection(table).select('*');
      if (where) {
        query = query.where(where);
      }
      if (orderBy) {
        query = query.orderBy(orderBy);
      }
      return query;
    },

    /**
     * Subscribes to the creation of notes: when a published note is created, points the remark
     * to the given subject.
     */
    subscribeRemarkReowner({ strapi }, { remarkId, subjectId, subjectType }) {
      unsubscribeReowner = strapi.db.lifecycles.subscribe({
        models: [NOTE_UID],
        async afterCreate(event) {
          if (event.result?.publishedAt !== null && event.result?.publishedAt !== undefined) {
            await strapi.db.query(REMARK_UID).update({
              where: { id: remarkId },
              data: { subject: { id: subjectId, __type: subjectType } },
            });
          }
        },
      });
    },

    unsubscribe() {
      unsubscribeReowner?.();
      unsubscribeReowner = undefined;
    },
  },
};
