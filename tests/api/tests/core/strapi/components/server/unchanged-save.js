'use strict';

/**
 * Records the calls of `strapi.db.query(uid).update` once `spyOnUpdate` wrapped it, and returns
 * their arguments.
 */
let calls = [];

module.exports = {
  actions: {
    spyOnUpdate({ strapi }, { uid }) {
      const repository = strapi.db.query(uid);
      const { update } = repository;
      repository.update = (...args) => {
        calls.push(args);
        return update.apply(repository, args);
      };
    },
    updateCalls() {
      return calls;
    },
    clearUpdateCalls() {
      calls = [];
    },
  },
};
