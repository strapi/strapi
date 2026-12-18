'use strict';

/**
 * A private upload provider whose privacy the test switches: the local provider's methods are
 * replaced in `register`, after the upload plugin created its provider and before its bootstrap
 * (which only signs the Document Service results when the provider is private then).
 */

let isPrivate = true;

module.exports = {
  register({ strapi }) {
    Object.assign(strapi.plugin('upload').provider, {
      isPrivate() {
        return isPrivate;
      },
      getSignedUrl() {
        return { url: 'signedUrl' };
      },
      uploadStream(file) {
        file.url = 'strapi.jpg';
      },
      upload(file) {
        file.url = 'strapi.jpg';
      },
      delete() {},
      checkFileSize() {},
    });
  },

  actions: {
    setPrivate(_context, { value }) {
      isPrivate = value;
    },

    /** `strapi.entityService[method](...args)`. */
    entityService({ strapi }, { method, args }) {
      return strapi.entityService[method](...args);
    },
  },
};
