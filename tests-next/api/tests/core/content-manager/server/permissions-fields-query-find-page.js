'use strict';

/**
 * A spy on `findPage` of the Content Manager's document-manager service: `spy` records the
 * arguments of each call, `calls` returns them, `restore` puts the original back.
 */
let original = null;
let calls = [];

const getDocumentManager = (strapi) => strapi.plugin('content-manager').service('document-manager');

module.exports = {
  actions: {
    spy({ strapi }) {
      const documentManager = getDocumentManager(strapi);
      original = documentManager.findPage;
      calls = [];
      documentManager.findPage = (...args) => {
        calls.push(args);
        return original.apply(documentManager, args);
      };
    },
    calls() {
      return calls;
    },
    restore({ strapi }) {
      if (original) {
        getDocumentManager(strapi).findPage = original;
        original = null;
      }
    },
  },
};
