'use strict';

/**
 * A route pinned to the old strategy name, which echoes what the strategy put on the context
 * (`register`, before the content API routes are built).
 */

module.exports = {
  register({ strapi }) {
    strapi.server.routes({
      type: 'content-api',
      routes: [
        {
          method: 'GET',
          path: '/end-users-test/strategy',
          handler(ctx) {
            ctx.body = { name: ctx.state.auth.strategy.name, role: ctx.state.user.role };
          },
          config: {
            auth: {
              strategies: ['users-permissions'],
              scope: ['plugin::end-users.permissions.forCaller'],
            },
          },
        },
      ],
    });
  },
};
