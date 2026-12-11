'use strict';

/**
 * The routes of the policies suite: one custom route per policy, added in `bootstrap` (a route's
 * policies are resolved when it is added, so the plugins must be loaded). The scope is one the
 * end-users strategy lets any of its callers through, so the Public role reaches the policy too:
 * a project would grant its own action to the roles that may call the route, Public included.
 *
 * With `END_USERS_POLICY_ROUTES=misconfigured` the app gets one route whose `has-role` policy
 * names no role instead, which has to stop the start.
 */

const BASE = '/end-users-test/policies';

const ROUTES = {
  authenticated: ['plugin::end-users.is-authenticated'],
  editor: [{ name: 'plugin::end-users.has-role', config: { roles: ['Editors'] } }],
  'editor-and-reviewer': [
    {
      name: 'plugin::end-users.has-role',
      config: { roles: ['Editors', 'Reviewers'], mode: 'all' },
    },
  ],
  verified: ['plugin::end-users.is-verified'],
  'two-factor': ['plugin::end-users.has-two-factor'],
};

const MISCONFIGURED = {
  misconfigured: [{ name: 'plugin::end-users.has-role', config: { roles: [] } }],
};

const routesFor = (policies) =>
  Object.entries(policies).map(([name, list]) => ({
    method: 'GET',
    path: `${BASE}/${name}`,
    handler(ctx) {
      ctx.body = { passed: name, user: ctx.state.user?.documentId ?? null };
    },
    config: {
      auth: { scope: ['plugin::end-users.permissions.forCaller'] },
      policies: list,
    },
  }));

module.exports = {
  bootstrap({ strapi }) {
    const policies =
      process.env.END_USERS_POLICY_ROUTES === 'misconfigured' ? MISCONFIGURED : ROUTES;

    strapi.server.routes({ type: 'content-api', routes: routesFor(policies) });
  },

  actions: {
    /** A custom role, as an admin makes one (the service sets what a role needs besides its name) */
    async createRole({ strapi }, { name }) {
      await strapi.plugin('end-users').service('role').create({ name });
    },
  },
};
