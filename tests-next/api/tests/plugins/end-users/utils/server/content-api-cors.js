'use strict';

/**
 * A strict CORS configuration for a front end on another site: one origin, with credentials, and
 * the request id exposed. `register` replaces the middleware list before the server is built from
 * it. The origin is `http://localhost:5173` (`TEST_ORIGIN` of `../constants.ts`).
 */

const ORIGIN = 'http://localhost:5173';

module.exports = {
  register({ strapi }) {
    strapi.config.set('middlewares', [
      'strapi::logger',
      'strapi::errors',
      'strapi::security',
      {
        name: 'strapi::cors',
        config: {
          origin: [ORIGIN],
          credentials: true,
          expose: ['x-request-id'],
          headers: ['Content-Type', 'Authorization'],
        },
      },
      'strapi::poweredBy',
      'strapi::query',
      'strapi::body',
      'strapi::session',
      'strapi::favicon',
      'strapi::public',
    ]);
  },
};
