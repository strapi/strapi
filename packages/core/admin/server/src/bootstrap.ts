import { merge, difference, isEmpty } from 'lodash';

import type { Core } from '@strapi/types';
// The admin schemas type the events of the `admin::user` and `admin::role` subscribers, also in the
// EE program, which compiles this file through `ee/server/src/bootstrap.ts`.
import type {} from './types/content-types';
import { async, quoteForLog } from '@strapi/utils';
import { getService } from './utils';
import {
  getTokenOptions,
  getLegacyExpiresInSeconds,
  hasUserConfiguredAuthOptionsExpiresIn,
} from './services/token';
import adminActions from './config/admin-actions';
import adminConditions from './config/admin-conditions';
import constants from './services/constants';
import { persistTablesWithPrefix } from '../../ee/server/src/services/persist-tables';
import {
  DEFAULT_MAX_REFRESH_TOKEN_LIFESPAN,
  DEFAULT_IDLE_REFRESH_TOKEN_LIFESPAN,
  DEFAULT_MAX_SESSION_LIFESPAN,
  DEFAULT_IDLE_SESSION_LIFESPAN,
} from '../../shared/utils/session-auth';

const defaultAdminAuthSettings = {
  providers: {
    autoRegister: false,
    defaultRole: null,
    ssoLockedRoles: null,
  },
};

const registerPermissionActions = async () => {
  // With strict types, the registered contract checks the action IDs. Without them, the build
  // resolves the lookup to develop's `Core.Service`, which takes the readonly `as const` list.
  await (
    getService('permission') as Core.ServiceFor<'admin::permission'>
  ).actionProvider.registerMany(adminActions.actions);
};

const registerAdminConditions = async () => {
  await getService('permission').conditionProvider.registerMany(adminConditions.conditions);
};

export const registerModelHooks = () => {
  const { sendDidChangeInterfaceLanguage } = getService('metrics');

  strapi.db.lifecycles.subscribe({
    models: ['admin::user'],
    afterCreate: sendDidChangeInterfaceLanguage,
    afterDelete: sendDidChangeInterfaceLanguage,
    async beforeDelete(event) {
      // Delete the admin API tokens owned by the user this query deletes, before its row is
      // removed. `delete` removes the first user matching `where`, whatever its keys, and throws
      // without a `where`.
      const { where } = event.params;
      if (where === undefined || isEmpty(where)) {
        return;
      }

      const user = await strapi.db.query('admin::user').findOne({ where, select: ['id'] });
      if (user !== null) {
        await getService('api-token-admin').deleteTokensForUser(user.id);
      }
    },
    async afterUpdate(event) {
      if (event.params.data?.preferedLanguage) {
        sendDidChangeInterfaceLanguage();
      }
      if (event.params.data?.roles !== undefined) {
        // We re-sync token permissions for all owner users with their role when the user is updated
        await getService('api-token-admin').syncPermissionsForUser(event.result.id);
      }
    },
  });

  strapi.db.lifecycles.subscribe({
    models: ['admin::role'],
    // We re-sync token permissions for all owner users with this role when the role is deleted
    async beforeDelete(event) {
      const { where } = event.params;
      if (where === undefined || isEmpty(where)) {
        return;
      }

      const role = await strapi.db.query('admin::role').findOne({ where, select: ['id'] });
      if (role === null) {
        return;
      }

      const users = await strapi.db.query('admin::user').findMany({
        where: { roles: { id: role.id } },
        select: ['id'],
      });
      event.state.affectedUserIds = users.map((u: { id: unknown }) => u.id);
    },
    async afterDelete(event) {
      for (const userId of (event.state.affectedUserIds as unknown[]) ?? []) {
        await getService('api-token-admin').syncPermissionsForUser(userId as string | number);
      }
    },
  });
};

const syncAuthSettings = async () => {
  const adminStore = await strapi.store({ type: 'core', name: 'admin' });
  const adminAuthSettings = await adminStore.get({ key: 'auth' });
  const newAuthSettings = merge({}, defaultAdminAuthSettings, adminAuthSettings);

  const roleExists = await getService('role').exists({
    id: newAuthSettings.providers.defaultRole,
  });

  // Reset the default SSO role if it has been deleted manually
  if (!roleExists) {
    newAuthSettings.providers.defaultRole = null;
  }

  await adminStore.set({ key: 'auth', value: newAuthSettings });
};

type APITokenPermissionRow = {
  action: string;
  token?: { id: number | string; name?: string } | null;
};

// Bounds the `IN (...)` list the token populate binds, below every database's parameter limit
export const REMOVED_API_TOKEN_PERMISSIONS_BATCH_SIZE = 1000;

/**
 * Reads the permissions about to be removed with their token, in batches,
 * so the token populate never binds one parameter per stored permission
 */
const findAPITokenPermissionsByActions = async (actions: string[]) => {
  const permissions: APITokenPermissionRow[] = [];

  for (let offset = 0; ; offset += REMOVED_API_TOKEN_PERMISSIONS_BATCH_SIZE) {
    const batch: APITokenPermissionRow[] = await strapi.db
      .query('admin::api-token-permission')
      .findMany({
        select: ['id', 'action'],
        where: { action: { $in: actions } },
        populate: { token: { select: ['id', 'name'] } },
        orderBy: { id: 'asc' },
        limit: REMOVED_API_TOKEN_PERMISSIONS_BATCH_SIZE,
        offset,
      });

    permissions.push(...batch);

    if (batch.length < REMOVED_API_TOKEN_PERMISSIONS_BATCH_SIZE) {
      return permissions;
    }
  }
};

export const syncAPITokensPermissions = async () => {
  const validPermissions = strapi.contentAPI.permissions.providers.action.keys();
  const permissionsInDB = await async.pipe(
    strapi.db.query('admin::api-token-permission').findMany,
    (permissions: { action: string }[]) => permissions.map((permission) => permission.action)
  )();

  const unknownPermissions = [...new Set(difference(permissionsInDB, validPermissions))];

  if (unknownPermissions.length > 0) {
    // Read before deleting: the rows and their token are gone afterwards
    const removedPermissions = await findAPITokenPermissionsByActions(unknownPermissions);

    await strapi.db
      .query('admin::api-token-permission')
      .deleteMany({ where: { action: { $in: unknownPermissions } } });

    const tokens = new Map(
      removedPermissions
        .map((permission) => permission.token)
        .filter((token): token is NonNullable<APITokenPermissionRow['token']> => token != null)
        .map((token) => [token.id, `${quoteForLog(token.name)} (id ${token.id})`])
    );
    const withoutTokenCount = removedPermissions.filter(
      (permission) => permission.token == null
    ).length;

    strapi.log.warn(
      `Removed ${removedPermissions.length} stored API token permission(s) whose action is no longer registered. ` +
        `Actions: ${unknownPermissions.map(quoteForLog).join(', ')}. ` +
        `API tokens: ${tokens.size === 0 ? 'none' : Array.from(tokens.values()).join(', ')}. ` +
        `Without API token: ${withoutTokenCount}.`
    );
  }
};

/**
 * Ensures the creation of default API tokens during the app creation.
 *
 * Checks the database for existing users and API tokens:
 * - If there are no users and no API tokens, it creates two default API tokens:
 *   1. A "Read Only" API token with permissions for accessing resources.
 *   2. A "Full Access" API token with permissions for accessing and modifying resources.
 *
 * @sideEffects Creates new API tokens in the database if conditions are met.
 */

const createDefaultAPITokensIfNeeded = async () => {
  const userService = getService('user');
  const apiTokenService = getService('api-token-content-api');

  const usersCount = await userService.count();
  const apiTokenCount = await apiTokenService.countAll();

  if (usersCount === 0 && apiTokenCount === 0) {
    for (const token of constants.DEFAULT_API_TOKENS) {
      await apiTokenService.create(token);
    }
  }
};

export default async ({ strapi }: { strapi: Core.Strapi }) => {
  // Get the merged token options (includes defaults merged with user config)
  const { options } = getTokenOptions();
  const legacyExpiresIn = getLegacyExpiresInSeconds();
  const legacyMaxRefreshFallback = legacyExpiresIn ?? DEFAULT_MAX_REFRESH_TOKEN_LIFESPAN;
  const legacyMaxSessionFallback = legacyExpiresIn ?? DEFAULT_MAX_SESSION_LIFESPAN;

  // Warn only when the user set legacy admin.auth.options.expiresIn. Merged JWT options always
  // include the default expiresIn ('30d'), so reading merged options alone is a false positive.
  const hasLegacyExpires = hasUserConfiguredAuthOptionsExpiresIn(
    strapi.config.get('admin.auth.options')
  );
  const hasNewMaxRefresh = strapi.config.get('admin.auth.sessions.maxRefreshTokenLifespan') != null;
  const hasNewMaxSession = strapi.config.get('admin.auth.sessions.maxSessionLifespan') != null;

  if (hasLegacyExpires && (!hasNewMaxRefresh || !hasNewMaxSession)) {
    strapi.log.warn(
      'admin.auth.options.expiresIn is deprecated and will be removed in Strapi 6. Please configure admin.auth.sessions.maxRefreshTokenLifespan and admin.auth.sessions.maxSessionLifespan.'
    );
  }

  strapi.sessionManager.defineOrigin('admin', {
    jwtSecret: strapi.config.get<Core.Config.Admin['auth']['secret']>('admin.auth.secret'),
    accessTokenLifespan: strapi.config.get('admin.auth.sessions.accessTokenLifespan', 30 * 60),
    maxRefreshTokenLifespan: strapi.config.get(
      'admin.auth.sessions.maxRefreshTokenLifespan',
      legacyMaxRefreshFallback
    ),
    idleRefreshTokenLifespan: strapi.config.get(
      'admin.auth.sessions.idleRefreshTokenLifespan',
      DEFAULT_IDLE_REFRESH_TOKEN_LIFESPAN
    ),
    maxSessionLifespan: strapi.config.get(
      'admin.auth.sessions.maxSessionLifespan',
      legacyMaxSessionFallback
    ),
    idleSessionLifespan: strapi.config.get(
      'admin.auth.sessions.idleSessionLifespan',
      DEFAULT_IDLE_SESSION_LIFESPAN
    ),
    algorithm: options?.algorithm,
    // Pass through all JWT options (includes privateKey, publicKey, and any other options)
    jwtOptions: options,
  });

  const isProduction = process.env.NODE_ENV === 'production';
  const adminCookieSecure = strapi.config.get('admin.auth.cookie.secure');
  if (isProduction && adminCookieSecure === false) {
    strapi.log.warn(
      'Server is in production mode, but admin.auth.cookie.secure has been set to false. This is not recommended and will allow cookies to be sent over insecure connections.'
    );
  }

  // The audit-log content type is registered in every edition: persist its table with it
  await persistTablesWithPrefix('strapi_audit_logs');

  await registerAdminConditions();
  await registerPermissionActions();
  registerModelHooks();

  const permissionService = getService('permission');
  const userService = getService('user');
  const roleService = getService('role');
  const apiTokenService = getService('api-token-content-api');
  const transferService = getService('transfer');
  const tokenService = getService('token');

  await roleService.createRolesIfNoneExist();
  await roleService.displayWarningIfNoSuperAdmin();

  // Actions can still be registered in the app bootstrap, which runs after the admin one
  strapi.hook('strapi::app.afterBootstrap').register(async () => {
    // An action registered after the cleanup would lose its permissions, so registering throws
    permissionService.actionProvider.lock();

    await roleService.resetSuperAdminPermissions();
    await permissionService.cleanPermissionsInDatabase();
  });

  await userService.displayWarningIfUsersDontHaveRole();

  await syncAuthSettings();
  await syncAPITokensPermissions();
  await getService('api-token-admin').syncPermissionsForAllUsers();

  await getService('metrics').sendUpdateProjectInformation(strapi);
  getService('metrics').startCron(strapi);

  apiTokenService.checkSaltIsDefined();
  transferService.token.checkSaltIsDefined();
  tokenService.checkSecretIsDefined();

  await createDefaultAPITokensIfNeeded();
};
