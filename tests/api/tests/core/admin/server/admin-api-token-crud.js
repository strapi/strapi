'use strict';

module.exports = {
  actions: {
    // `Date.now()` answers `now` until the server stops: a token expires at `Date.now() + lifespan`
    freezeDateNow(_, { now }) {
      Date.now = () => now;
    },

    // The content API actions a custom token can hold, until the next call
    stubActionKeys({ strapi }, { keys }) {
      strapi.contentAPI.permissions.providers.action.keys = () => keys;
    },

    // A row stored before `kind` was persisted. Returns the number of updated rows.
    setKindNull({ strapi }, { id }) {
      return strapi.db.connection('strapi_api_tokens').where({ id }).update({ kind: null });
    },

    findRawToken({ strapi }, { id }) {
      return strapi.db.connection('strapi_api_tokens').select('id', 'kind').where({ id }).first();
    },

    decrypt({ strapi }, { encryptedKey }) {
      return strapi.service('admin::encryption').decrypt(encryptedKey);
    },
  },
};
