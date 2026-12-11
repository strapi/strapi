import type { Core } from '@strapi/types';
import registerAdminPanelRoute from './routes/serve-admin-panel';
import adminAuthStrategy from './strategies/admin';
import { createAiAdminService } from './ai/services/ai';
import contentApiTokenAuthStrategy from './strategies/content-api-token';
import adminTokenAuthStrategy from './strategies/admin-token';
import { migrateAdminPreferedLanguageDkToDa } from './migrations/database/migrate-prefered-language-dk-to-da';
import { migrateAdminHashRegistrationTokens } from './migrations/database/hash-registration-tokens';
import { createPermissionFieldRenamer } from './services/permission/rename-fields';
import { registerAuditLogsEntitlements } from '../../ee/server/src/audit-logs/entitlements';
import mfa from './mfa';

export default ({ strapi }: { strapi: Core.Strapi }) => {
  strapi.db.migrations.providers.internal.register(migrateAdminPreferedLanguageDkToDa);
  strapi.db.migrations.providers.internal.register(migrateAdminHashRegistrationTokens);
  // Generated rename migrations carry field renames to admin permissions; this
  // must be registered before user migrations run (during schema sync).
  strapi.db.schema.registerAttributeRenameHandler(createPermissionFieldRenamer({ strapi }));

  const passportMiddleware = strapi.service('admin::passport').init();

  strapi.server.api('admin').use(passportMiddleware);
  strapi.get('auth').register('admin', adminAuthStrategy);
  strapi.get('auth').register('admin', adminTokenAuthStrategy);
  strapi.get('auth').register('content-api', contentApiTokenAuthStrategy);

  strapi.add('ai.admin', () => createAiAdminService({ strapi }));

  // Two-factor authentication's policy and middleware, only with its future flag on
  mfa.register({ strapi });

  // Here rather than in the EE register: that module is only loaded when the license is valid at
  // boot, and the Plan card still needs these limits for a license that lapsed before boot.
  registerAuditLogsEntitlements(strapi);

  const shouldServeAdminPanel = strapi.config.get('admin.serveAdminPanel');

  if (shouldServeAdminPanel) {
    registerAdminPanelRoute({ strapi });
  }
};
