'use strict';

/**
 * A spy on `clone` of the Content Manager's document-manager service, in place of the old test's
 * `jest.spyOn`: `calls` returns the body each call got, `clear` empties the list. JSON drops an
 * `undefined` body locale, so the test reads it as `undefined`, as before.
 */
let calls = [];

module.exports = {
  bootstrap({ strapi }) {
    const documentManager = strapi.plugin('content-manager').service('document-manager');
    const original = documentManager.clone;

    documentManager.clone = (...args) => {
      calls.push({ body: args[1] });
      return original.apply(documentManager, args);
    };
  },
  actions: {
    calls() {
      return calls;
    },
    clear() {
      calls = [];
    },
  },
};
