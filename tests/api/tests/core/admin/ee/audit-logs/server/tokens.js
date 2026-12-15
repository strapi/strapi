'use strict';

/** The content API actions a custom token can be given, replaced until restored. */

let originalKeys = null;

module.exports = {
  actions: {
    fakeContentApiActions({ strapi }, { keys }) {
      const provider = strapi.contentAPI.permissions.providers.action;
      originalKeys = provider.keys;
      provider.keys = () => keys;
    },

    restoreContentApiActions({ strapi }) {
      if (originalKeys) {
        strapi.contentAPI.permissions.providers.action.keys = originalKeys;
        originalKeys = null;
      }
    },
  },
};
