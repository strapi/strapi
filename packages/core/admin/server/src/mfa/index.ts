import type { Core } from '@strapi/types';

import { getService } from '../utils';
import adminActions from '../config/admin-actions';
import isMfaEnabled from '../policies/isMfaEnabled';
import isSessionAuthenticated from '../policies/isSessionAuthenticated';
import mfaRateLimit from '../middlewares/mfa-rate-limit';
import { MFA_ACTION_UIDS } from '../services/permission/dormant-actions';
import { persistTablesWithPrefix } from '../../../ee/server/src/services/persist-tables';
import { warnIfCorsBlocksReauthHeader } from './cors-check';
import { isMfaFlagOn } from './flag';
import { registerMfaModelHooks } from './model-hooks';
import { MFA_MODELS } from './models';

export { FUTURE_FLAG, isMfaFlagOn } from './flag';

/**
 * The `security-settings.*` actions. Still gated on the kill switch inside the flag: a role's
 * grants of them are kept while they are unregistered (see `dormant-actions.ts`).
 */
const registerMfaActions = async () => {
  if (!getService('mfa').isEnabled()) {
    return;
  }

  await getService('permission').actionProvider.registerMany(
    adminActions.actions.filter((action) => MFA_ACTION_UIDS.has(action.uid))
  );
};

/**
 * Admin two-factor authentication, behind the `unstableAdminMfa` future flag. With the flag off
 * nothing of the feature is registered, so the install behaves as one without it. Services and
 * controllers stay registered, as in the Content Manager's custom order: nothing reaches them
 * without a route. The routes themselves are the `mfa` and `reset-password` routers in
 * `routes/index.ts`.
 *
 * With the flag on, the `admin.auth.mfa.enabled` kill switch still works: the routes exist and the
 * `admin::isMfaEnabled` policy answers 404.
 */
export default {
  register({ strapi }: { strapi: Core.Strapi }) {
    if (!isMfaFlagOn(strapi)) {
      return;
    }

    // Before the database loads its schema, like the Content Manager's history model
    MFA_MODELS.forEach((model) => strapi.get('models').add(model));
    strapi.get('policies').add('admin::', { isMfaEnabled, isSessionAuthenticated });
    strapi.get('middlewares').add('admin::', { 'mfa-rate-limit': mfaRateLimit });
  },

  /**
   * Called from the admin bootstrap before the default roles are created, so the actions exist
   * when they are.
   */
  async bootstrap({ strapi }: { strapi: Core.Strapi }) {
    if (!isMfaFlagOn(strapi)) {
      // Only records a switch-off on an install that once had the feature on; see
      // `syncFeatureState`. The rest of the service bootstrap needs the feature enabled.
      await getService('mfa').bootstrap();
      return;
    }

    warnIfCorsBlocksReauthHeader(strapi);
    await persistTablesWithPrefix('strapi_admin_mfa');
    await registerMfaActions();
    registerMfaModelHooks();
    await getService('mfa').bootstrap();
  },
};
