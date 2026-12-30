'use strict';

module.exports = {
  actions: {
    server({ strapi }) {
      return {
        server:
          strapi.server === undefined
            ? undefined
            : { httpServer: { listening: strapi.server.httpServer.listening } },
      };
    },
  },
};
