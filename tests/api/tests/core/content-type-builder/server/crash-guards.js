'use strict';

module.exports = {
  actions: {
    addThrowingListener({ strapi }) {
      strapi.eventHub.on('content-type.update', () => {
        throw new Error('crash guard listener failed');
      });
    },
  },
};
