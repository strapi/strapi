'use strict';

/** `strapi.db.query` before `delayUserCreates`, to restore it. */
let originalQuery = null;

module.exports = {
  actions: {
    /**
     * Hold each `admin::user` create until a second one is pending, or for 50ms: two concurrent
     * registrations then both reach the create.
     */
    delayUserCreates({ strapi }) {
      if (originalQuery) {
        throw new Error('admin::user creates are already delayed');
      }

      const { db } = strapi;
      originalQuery = {
        own: Object.prototype.hasOwnProperty.call(db, 'query'),
        value: db.query,
      };
      const query = originalQuery.value.bind(db);
      const pendingCreates = [];

      db.query = (uid) => {
        const target = query(uid);

        if (uid !== 'admin::user') {
          return target;
        }

        return new Proxy(target, {
          get(queryTarget, prop) {
            if (prop !== 'create') {
              const value = queryTarget[prop];
              return typeof value === 'function' ? value.bind(queryTarget) : value;
            }

            return async (...args) => {
              await new Promise((resolve) => {
                pendingCreates.push(resolve);

                if (pendingCreates.length === 2) {
                  pendingCreates.forEach((release) => release());
                  return;
                }

                setTimeout(resolve, 50);
              });

              return queryTarget.create(...args);
            };
          },
        });
      };

      return true;
    },

    restoreUserCreates({ strapi }) {
      if (originalQuery) {
        if (originalQuery.own) {
          strapi.db.query = originalQuery.value;
        } else {
          delete strapi.db.query;
        }
        originalQuery = null;
      }

      return true;
    },
  },
};
