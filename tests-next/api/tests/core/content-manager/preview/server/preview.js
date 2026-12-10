'use strict';

/**
 * The preview config of the old test: a handler that records the params it gets, set with
 * `strapi.config.set` after boot (the preview service reads the config on every request).
 */
let handlerCalls = [];

module.exports = {
  actions: {
    configure({ strapi }) {
      strapi.config.set('admin.preview', {
        enabled: true,
        config: {
          handler(uid, params) {
            handlerCalls.push(params);
            const { documentId, locale, status } = params;
            return `/preview/${uid}/${documentId}?locale=${locale}&status=${status}`;
          },
        },
      });
    },

    clearHandlerCalls() {
      handlerCalls = [];
    },

    /**
     * The params of each call. JSON drops a key whose value is `undefined`: such keys are listed
     * apart, so the test can tell a missing key from an undefined one, as the old test could.
     */
    handlerCalls() {
      return handlerCalls.map((params) => ({
        params,
        undefinedKeys: Object.keys(params).filter((key) => params[key] === undefined),
      }));
    },
  },
};
