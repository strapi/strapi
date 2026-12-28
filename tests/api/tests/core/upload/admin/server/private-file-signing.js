'use strict';

/**
 * A private upload provider: the local one, whose URLs come back signed. Set in `register`, after
 * the upload plugin creates its provider and before its bootstrap reads `isPrivate()` to sign
 * the media of documents.
 */
module.exports = {
  register({ strapi }) {
    const { provider } = strapi.plugin('upload');
    provider.isPrivate = () => true;
    provider.getSignedUrl = () => ({ url: 'signedUrl' });
  },
};
