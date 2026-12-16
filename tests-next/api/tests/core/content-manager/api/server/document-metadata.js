'use strict';

/**
 * The Content Manager's document metadata service, which the old test called in its own process:
 * `formatDocumentWithMetadata(uid, document, opts)`, with the document as the test read it.
 */
module.exports = {
  actions: {
    formatDocument({ strapi }, { uid, document, opts }) {
      return strapi
        .plugin('content-manager')
        .service('document-metadata')
        .formatDocumentWithMetadata(uid, document, opts);
    },
  },
};
