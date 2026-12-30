'use strict';

/**
 * What the content API permission suites do in the server that no route reaches: a route that says
 * who the strategy took the caller for, three project conditions, the plugin's role, permission and
 * engine services, the `entry.create` events the server emitted, a webhook added to the runner,
 * the explain settings, and the debug log calls. The route and the conditions are added in
 * `register` (a condition cannot be added once Strapi is loaded), the event listener in
 * `bootstrap`.
 */

const ARTICLE_UID = 'api::article.article';
const PROFILE_UID = 'plugin::end-users.profile';

/**
 * A static condition on the entry's own data (what a write must leave behind to be allowed), a
 * condition on the data of the caller's own profile (what an update of it must leave behind), and
 * a code condition on a profile placeholder (the user sees the entries of their organization).
 * Their names are in `../content-api-permissions.ts`.
 */
const CONDITIONS = [
  {
    name: 'api::title-starts-ok',
    displayName: 'Title starts with ok',
    subjects: [ARTICLE_UID],
    query: { title: { $startsWith: 'ok' } },
  },
  {
    name: 'api::own-profile-nickname-ok',
    displayName: 'Own profile, nickname starts with ok',
    subjects: [PROFILE_UID],
    query: {
      user: { documentId: { $eq: '$user.documentId' } },
      nickname: { $startsWith: 'ok' },
    },
  },
  {
    name: 'api::in-my-organization',
    displayName: 'In my organization',
    subjects: [ARTICLE_UID],
    query: { organization: { documentId: { $eq: '$profile.organization.documentId' } } },
  },
];

const created = [];
const debugCalls = [];
let originalDebug = null;

module.exports = {
  async register({ strapi }) {
    // A route with no scope: what a signed-in user is, as the strategy leaves it on the context
    strapi.server.routes({
      type: 'content-api',
      routes: [
        {
          method: 'GET',
          path: '/end-users-test/whoami',
          handler(ctx) {
            const { auth } = ctx.state;

            ctx.body = {
              user: ctx.state.user ?? null,
              credentialsAreTheUser: auth.credentials === ctx.state.user,
              strategy: auth.strategy.name,
              isAuthenticated: ctx.state.isAuthenticated,
              // An API token that is not custom has no ability at all
              canFind: auth.ability ? auth.ability.can('api::note.note.find') : null,
              canFindOne: auth.ability ? auth.ability.can('api::note.note.findOne') : null,
            };
          },
        },
      ],
    });

    for (const condition of CONDITIONS) {
      await strapi.contentAPI.permissions.providers.condition.register(condition);
    }
  },

  bootstrap({ strapi }) {
    strapi.eventHub.on('entry.create', (event) => {
      created.push({ uid: event.uid, title: event.entry?.title ?? null });
    });
  },

  actions: {
    /** A custom role, through the plugin's role service (`permissions` are rows, `requireTwoFactor` a flag) */
    async createRole({ strapi }, args) {
      const role = await strapi.plugin('end-users').service('role').create(args);

      return { documentId: role.documentId };
    },

    /** The built-in role new users get */
    async defaultRole({ strapi }) {
      const role = await strapi.plugin('end-users').service('role').getDefault();

      return { documentId: role.documentId };
    },

    /** The permission service's diff, which clears the ability cache as an admin's save does */
    async applyDiff({ strapi }, { roleDocumentId, diff }) {
      await strapi.plugin('end-users').service('permission').applyDiff(roleDocumentId, diff);
    },

    /** The permission rows stored for the roles */
    findForRoles({ strapi }, { roleDocumentIds }) {
      return strapi.plugin('end-users').service('permission').findForRoles(roleDocumentIds);
    },

    /** Ends every session of the user, as the engine does for a password change */
    async revokeSessions({ strapi }, { userDocumentId }) {
      await strapi.plugin('end-users').service('engine').get().revokeSessions(userDocumentId);
    },

    /** The origin the server derives for itself, which the cookie checks let through */
    serverOrigin({ strapi }) {
      return new URL(strapi.config.get('server.url') || strapi.config.get('server.absoluteUrl'))
        .origin;
    },

    /** The `entry.create` events the server emitted since the last `clearCreated` */
    created(_, { uid } = {}) {
      return uid ? created.filter((event) => event.uid === uid) : created;
    },

    clearCreated() {
      created.length = 0;
    },

    /** A webhook in the runner, for a receiver of the test (`events` as the admin gives them) */
    addWebhook({ strapi }, { webhook }) {
      strapi.get('webhookRunner').add(webhook);
    },

    removeWebhook({ strapi }, { webhook }) {
      strapi.get('webhookRunner').remove(webhook);
    },

    /**
     * Sets `autoReload` (what the explain header needs, on under `strapi develop`) and the plugin's
     * `explain` option, and gives the values they had so a test puts them back
     */
    setExplain({ strapi }, { autoReload, explain }) {
      const previous = {
        autoReload: strapi.config.get('autoReload') ?? null,
        explain: strapi.config.get('plugin::end-users.explain') ?? null,
      };

      strapi.config.set('autoReload', autoReload);
      strapi.config.set('plugin::end-users.explain', explain);

      return previous;
    },

    /** Starts keeping what `strapi.log.debug` is called with, and calls through */
    spyDebug({ strapi }) {
      debugCalls.length = 0;

      if (originalDebug === null) {
        originalDebug = strapi.log.debug;
        strapi.log.debug = function debug(...args) {
          debugCalls.push(args[0]);

          return originalDebug.apply(this, args);
        };
      }
    },

    debugCalls() {
      return debugCalls;
    },

    restoreDebug({ strapi }) {
      if (originalDebug !== null) {
        strapi.log.debug = originalDebug;
        originalDebug = null;
      }
    },
  },
};
