'use strict';

/**
 * A private upload provider whose privacy the test switches: the local provider's methods are
 * replaced in `register`, after the upload plugin created its provider and before its bootstrap.
 */

let isPrivate = true;

module.exports = {
  register({ strapi }) {
    Object.assign(strapi.plugin('upload').provider, {
      isPrivate() {
        return isPrivate;
      },
      getSignedUrl(file) {
        return { url: `signed:${file.url}` };
      },
      uploadStream(file) {
        file.url = 'test-file.jpg';
      },
      upload(file) {
        file.url = 'test-file.jpg';
      },
      delete() {},
      checkFileSize() {},
    });
  },

  actions: {
    setPrivate(_context, { value }) {
      isPrivate = value;
    },
  },
};
