'use strict';

/**
 * History versions are written by an `onCommit` hook, after the document write has answered.
 * The old tests waited for those hooks with `strapi.db.settleTransactionHooks()` before reading
 * the versions: this action does the same in the server. It returns false when the hooks were
 * still running after the database's drain timeout.
 */
module.exports = {
  actions: {
    settleTransactionHooks({ strapi }) {
      return strapi.db.settleTransactionHooks();
    },
  },
};
