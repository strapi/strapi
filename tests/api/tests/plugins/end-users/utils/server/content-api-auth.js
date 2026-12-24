'use strict';

/**
 * What the content API auth suites do in the server that no route reaches: a route that answers
 * with the strategy the caller went through, the plugin's role service, the email templates, the
 * shape of the plugin's tables, and the two Better Auth values a test cannot make from outside
 * (an encrypted authenticator secret, a signed change-email token). The route is added in
 * `register`, before the content API routes are built.
 */

const dynamicImport = (specifier) =>
  // The plugin's dependencies are ES modules; a real `import()` loads them from this CommonJS file

  import(specifier);

module.exports = {
  register({ strapi }) {
    strapi.server.routes({
      type: 'content-api',
      routes: [
        {
          // What the strategy answers to, and what it leaves on the context
          method: 'GET',
          path: '/end-users-test/strategy',
          handler(ctx) {
            ctx.body = { name: ctx.state.auth.strategy.name, role: ctx.state.user.role };
          },
          // Core needs a scope; this one is let through for any caller of the strategy.
          config: {
            auth: {
              strategies: ['end-users'],
              scope: ['plugin::end-users.permissions.forCaller'],
            },
          },
        },
      ],
    });
  },

  actions: {
    /** `process.env.NODE_ENV` of the server: Better Auth skips its origin checks under `test` */
    nodeEnv() {
      return process.env.NODE_ENV ?? null;
    },

    /** A custom role, through the plugin's role service */
    async createRole({ strapi }, { name }) {
      const role = await strapi.plugin('end-users').service('role').create({ name });

      return { documentId: role.documentId };
    },

    /** The email template service's `update`, which an administrator's edit calls */
    async updateTemplate({ strapi }, { id, locale, values }) {
      await strapi.plugin('email').service('templates').update(id, locale, values);
    },

    async resetTemplate({ strapi }, { id, locale }) {
      await strapi.plugin('email').service('templates').reset(id, locale);
    },

    /** The indexes of the hot-path tables, and what the rate limit table is called */
    async tableShapes({ strapi }) {
      const { schemaInspector } = strapi.db.dialect;

      return {
        sessions: await schemaInspector.getIndexes('eu_sessions'),
        users: await schemaInspector.getIndexes('eu_users'),
        accounts: await schemaInspector.getIndexes('eu_accounts'),
        rateLimitCollection: strapi.contentTypes['plugin::end-users.rate-limit'].collectionName,
        hasRateLimitTable: await strapi.db.connection.schema.hasTable('eu_rate_limits'),
      };
    },

    /** The attributes the content type declares and the columns its table has */
    async attributesAndColumns({ strapi }, { uid, table }) {
      return {
        attributes: Object.keys(strapi.contentType(uid).attributes),
        columns: Object.keys(await strapi.db.connection(table).columnInfo()),
      };
    },

    /** An authenticator secret as Better Auth stores one imported from elsewhere (`base32:` prefix) */
    async encryptBase32Secret(_, { key, secret }) {
      const { symmetricEncrypt } = await dynamicImport('better-auth/crypto');

      return symmetricEncrypt({ key, data: `base32:${secret}` });
    },

    /** A change-email verification token, signed with the app's secret, valid for `expiresIn` seconds */
    async changeEmailToken({ strapi }, { secret, user, newEmail, expiresIn }) {
      const { createEmailVerificationToken } = await dynamicImport('better-auth/api');
      // The token names the user it was made for (Better Auth's id is the documentId)
      const row = await strapi.db
        .query('plugin::end-users.user')
        .findOne({ where: { email: user }, select: ['documentId'] });

      if (!row) {
        throw new Error(`changeEmailToken: no end user with email ${user}`);
      }

      return createEmailVerificationToken(secret, user, newEmail, expiresIn, {
        requestType: 'change-email-verification',
        userId: row.documentId,
      });
    },
  },
};
