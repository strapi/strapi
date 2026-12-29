'use strict';

/**
 * The two-factor API suites (`admin-mfa-*.api-test.ts`, `admin-user-credential-change`): what the
 * old suites did with `strapi` in the test process and no route or `queryDb` call covers. The
 * feature's state is read and written through its own store and services, as there.
 */

const SECURITY_SETTINGS = { type: 'core', name: 'admin' };

/** A model's rows, through the database layer: dates come back as strings through JSON. */
const countRows = (strapi, uid, where) => strapi.db.query(uid).count({ where });

module.exports = {
  actions: {
    /**
     * The state every two-factor suite starts from: mode optional with 7 days of grace, trusted
     * devices on for 30 days, passkeys on, no role required, and the given users with no factor.
     * Goes through the real store and the database layer.
     */
    async resetMfaState({ strapi }, { userIds = [] } = {}) {
      await strapi.store(SECURITY_SETTINGS).set({
        key: 'security-settings',
        value: {
          mfa: { mode: 'optional', graceDays: 7 },
          trustedDevices: { enabled: true, days: 30 },
          passkeys: { enabled: true },
        },
      });

      await strapi.db.query('admin::mfa-role-requirement').deleteMany({ where: {} });

      // Not the service's `disable`: that also signs the user's sessions out, and the suites keep
      // using the session they opened before this reset. The same rows `disable` removes.
      for (const userId of userIds) {
        const where = { userId: Number(userId) };
        await strapi.db.query('admin::mfa-factor').deleteMany({ where });
        await strapi.db.query('admin::mfa-recovery-code').deleteMany({ where });
        await strapi.db.query('admin::mfa-challenge').deleteMany({ where });
      }

      await strapi.db.query('admin::mfa-trusted-device').deleteMany({ where: {} });
      await strapi.db.query('admin::mfa-step-up').deleteMany({ where: {} });
      await strapi.db.query('admin::mfa-factor').deleteMany({ where: { type: 'passkey' } });
    },

    /** What enforcement decides for a user at their next session: the service's own outcome. */
    async enforce({ strapi }, { userId }) {
      return strapi.service('admin::mfa').enforce({ id: userId });
    },

    /** Writes the stored security settings as they are, past the controller's validation. */
    async setSecuritySettings({ strapi }, { value }) {
      await strapi.store(SECURITY_SETTINGS).set({ key: 'security-settings', value });
    },

    /**
     * An admin session for a user, minted by the session manager without a password or a second
     * factor, as the old `createUtils(strapi).login()` did: a test that needs an enrolled user's
     * session gets one without completing a challenge.
     */
    async mintAdminToken({ strapi }, { email }) {
      const user = await strapi.db.query('admin::user').findOne({ where: { email } });
      if (!user) {
        throw new Error(`No admin user ${email}`);
      }

      const sessionManager = strapi.sessionManager('admin');
      const refresh = await sessionManager.generateRefreshToken(
        String(user.id),
        '00000000-0000-4000-8000-000000000001',
        { type: 'session' }
      );
      const access = await sessionManager.generateAccessToken(refresh.token);
      if (!('token' in access)) {
        throw new Error('Failed to generate an admin access token');
      }
      return access.token;
    },

    /** A config value read on each request, changed in the running server. */
    setConfig({ strapi }, { path, value }) {
      strapi.config.set(path, value === null ? undefined : value);
    },

    /** Through the service, so whichever `admin::user` lifecycles are subscribed run. */
    async updateUser({ strapi }, { id, data }) {
      await strapi.service('admin::user').updateById(id, data);
    },

    /** Columns of a table, by name. Through knex: not every dialect's schema inspector has
     * `getColumns` (PostgreSQL's reads columns in bulk only). */
    async columns({ strapi }, { table }) {
      return Object.keys(await strapi.db.connection(table).columnInfo());
    },

    /** Foreign keys of a table, as the schema inspector reports them. */
    foreignKeys({ strapi }, { table }) {
      return strapi.db.dialect.schemaInspector.getForeignKeys(table);
    },

    /** Deletes a row straight from its table: no lifecycle and no cascade of Strapi's runs. */
    async deleteRawRow({ strapi }, { table, id }) {
      await strapi.db.connection(table).where({ id }).del();
    },

    /** Counts of the user's rows in each model, by uid. */
    async countUserRows({ strapi }, { uids, userId }) {
      const counts = {};
      for (const uid of uids) {
        counts[uid] = await countRows(strapi, uid, { userId });
      }
      return counts;
    },

    /**
     * What a boot with the feature off registered, or did not: the flag, the route table, the
     * models, the policy, middleware and actions, the tables and the persisted tables.
     */
    async featureRegistration({ strapi }) {
      const resetRoutes = Object.values(strapi.admin.routes)
        .flatMap((router) => router.routes)
        .filter((route) => route.path === '/reset-password');

      const persisted = (
        (await strapi.store.get({ type: 'core', key: 'persisted_tables' })) ?? []
      ).map((table) => (typeof table === 'string' ? table : table.name));

      const { actionProvider } = strapi.service('admin::permission');

      return {
        flagEnabled: strapi.features.future.isEnabled('unstableAdminMfa'),
        routePaths: strapi.server.listRoutes().map((layer) => layer.path),
        resetRouteMiddlewares: resetRoutes.map((route) => route.config?.middlewares ?? null),
        mfaModels: strapi
          .get('models')
          .get()
          .map((model) => model.uid)
          .filter((uid) => uid.startsWith('admin::mfa-')),
        hasFactorMetadata: strapi.db.metadata.has('admin::mfa-factor'),
        tables: await strapi.db.dialect.schemaInspector.getTables(),
        persistedTables: persisted,
        policies: Object.keys(strapi.get('policies').getAll('admin::')),
        middlewares: Object.keys(strapi.get('middlewares').getAll('admin::')),
        securitySettingsActions: {
          read: actionProvider.has('admin::security-settings.read'),
          update: actionProvider.has('admin::security-settings.update'),
        },
      };
    },

    /**
     * The feature-state marker as this boot left it, then what the boot work writes from the
     * state of an install that never had the flag on.
     */
    async featureStateWrite({ strapi }) {
      const store = strapi.store(SECURITY_SETTINGS);
      const afterBoot = (await store.get({ key: 'mfa-feature-state' })) ?? null;

      await store.delete({ key: 'mfa-feature-state' });
      await strapi.service('admin::mfa').bootstrap();

      const rowsAfterBootstrap = await countRows(strapi, 'strapi::core-store', {
        key: 'core_admin_mfa-feature-state',
      });

      return { afterBoot, rowsAfterBootstrap };
    },
  },
};
