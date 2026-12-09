'use strict';

/**
 * The content releases services, called in the server as the old test called them in its own
 * process. Results come back as JSON.
 */
module.exports = {
  actions: {
    call({ strapi }, { service, method, args = [] }) {
      return strapi
        .plugin('content-releases')
        .service(service)
        [method](...args);
    },
  },
};
