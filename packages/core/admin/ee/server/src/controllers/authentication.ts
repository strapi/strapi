import { pick } from 'lodash';
import type { Context, Next } from 'koa';

import compose from 'koa-compose';
import { emitAudit, errors } from '@strapi/utils';
import { validateProviderOptionsUpdate } from '../validation/authentication';
import { middlewares, utils } from './authentication-utils';
import {
  AUDITED_EVENTS,
  getSsoSettingsChanges,
} from '../../../../server/src/audit-logs/sso-settings';
import { getCallingAdminToken } from '../../../../server/src/services/permission/ceiling-requester';

const toProviderDTO = (provider: object) => pick(provider, ['uid', 'displayName', 'icon']);
const toProviderLoginOptionsDTO = (options: object) =>
  pick(options, ['autoRegister', 'defaultRole', 'ssoLockedRoles']);

const { PolicyError, ValidationError } = errors;

const providerAuthenticationFlow = compose([
  middlewares.authenticate,
  middlewares.redirectWithAuth,
]);

export default {
  async getProviders(ctx: Context) {
    const { providerRegistry } = strapi.service('admin::passport');

    ctx.body = providerRegistry.getAll().map(toProviderDTO);
  },

  async getProviderLoginOptions(ctx: Context) {
    const adminStore = await utils.getAdminStore();
    const { providers: providersOptions } = (await adminStore.get({ key: 'auth' })) as any;

    ctx.body = {
      data: toProviderLoginOptionsDTO(providersOptions),
    };
  },

  async updateProviderLoginOptions(ctx: Context) {
    const {
      request: { body },
    } = ctx;

    // With two-factor authentication on, the SSO-locked roles decide who is exempt from it, and
    // auto-registration hands out a role: changing them takes an interactive login and a step-up,
    // as the security settings do. With the feature off nothing more is asked.
    const mfa = strapi.service('admin::mfa');
    const mfaOn = mfa.isEnabled();
    if (mfaOn && getCallingAdminToken(ctx) !== null) {
      throw new PolicyError('This action needs an interactive admin session, not an API token');
    }

    await validateProviderOptionsUpdate(body);

    if (mfaOn) {
      // After the body is validated, so a malformed request does not burn the token
      await mfa.consumeStepUp(ctx, 'sso.providers.options.update');
    }

    const adminStore = await utils.getAdminStore();
    const currentAuthOptions = (await adminStore.get({ key: 'auth' })) as any;
    const newAuthOptions = { ...currentAuthOptions, providers: body };
    await adminStore.set({ key: 'auth', value: newAuthOptions });

    const changes = getSsoSettingsChanges(currentAuthOptions.providers, newAuthOptions.providers);

    if (Object.keys(changes).length > 0) {
      await emitAudit({ strapi }, AUDITED_EVENTS.SSO_SETTINGS_UPDATE, { changes });
    }

    strapi.telemetry.send('didUpdateSSOSettings');

    ctx.body = {
      data: toProviderLoginOptionsDTO(newAuthOptions.providers),
    };
  },

  providerLogin(ctx: Context, next: Next) {
    const {
      params: { provider: providerName },
    } = ctx;

    const { providerRegistry } = strapi.service('admin::passport');

    if (!providerRegistry.has(providerName)) {
      throw new ValidationError(`Invalid provider supplied: ${providerName}`);
    }

    return providerAuthenticationFlow(ctx, next);
  },
};
