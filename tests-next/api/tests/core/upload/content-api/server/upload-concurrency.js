'use strict';

/**
 * Counts the provider uploads in flight at the same time: `attach` wraps the upload entrypoints
 * that `@strapi/upload` calls on the provider (`uploadStream`, `upload`).
 */

let inflight = 0;
let maxInflight = 0;

module.exports = {
  actions: {
    attach({ strapi }) {
      const providerApi = strapi.plugin('upload').provider;

      const wrap = (key, impl) => {
        if (typeof impl !== 'function') {
          return;
        }

        providerApi[key] = async function wrappedUpload(...args) {
          inflight += 1;
          maxInflight = Math.max(maxInflight, inflight);
          try {
            const result = await impl.apply(this, args);
            return result;
          } finally {
            inflight -= 1;
          }
        };
      };

      wrap('uploadStream', providerApi.uploadStream);
      wrap('upload', providerApi.upload);
    },

    getMaxConcurrent() {
      return maxInflight;
    },

    reset() {
      inflight = 0;
      maxInflight = 0;
    },

    setConcurrentUploadSize({ strapi }, { value }) {
      strapi.config.set('plugin::upload.concurrentUploadSize', value);
    },
  },
};
