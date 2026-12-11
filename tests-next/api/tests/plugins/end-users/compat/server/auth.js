'use strict';

/**
 * What the compatible sign-in suite sets up in the server: two routes pinned to the old strategy
 * name (`register`, before the content API routes are built), and a listener that keeps what
 * `entry.create` was emitted with.
 */

const created = [];

module.exports = {
  register({ strapi }) {
    strapi.server.routes({
      type: 'content-api',
      routes: [
        {
          // Echoes what the strategy put on the context
          method: 'GET',
          path: '/end-users-test/strategy',
          handler(ctx) {
            ctx.body = { name: ctx.state.auth.strategy.name, role: ctx.state.user.role };
          },
          // Core needs a scope; this one is let through for any caller of the strategy.
          config: {
            auth: {
              strategies: ['users-permissions'],
              scope: ['plugin::end-users.permissions.forCaller'],
            },
          },
        },
        {
          // Needs an `api::` permission
          method: 'GET',
          path: '/end-users-test/governed',
          handler(ctx) {
            ctx.body = { ok: true };
          },
          config: {
            auth: { strategies: ['users-permissions'], scope: ['api::note.note.find'] },
          },
        },
      ],
    });
  },

  bootstrap({ strapi }) {
    strapi.eventHub.on('entry.create', (event) => {
      created.push({ uid: event.uid, entry: event.entry });
    });
  },

  actions: {
    created() {
      return created;
    },

    clearCreated() {
      created.length = 0;
    },
  },
};
