'use strict';

const NOTE_UID = 'api::op-note.op-note';

module.exports = {
  actions: {
    supportsOperator({ strapi }, { operator }) {
      return strapi.db.dialect.supportsOperator(operator);
    },

    findNotesCreatedAfter({ strapi }, { time }) {
      return strapi.documents(NOTE_UID).findMany({
        filters: { createdAt: { $gt: new Date(time) } },
      });
    },
  },
};
