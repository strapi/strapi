import '@strapi/types';
import passport from '../../../../../server/src/services/passport';
import createProviderRegistry, { type ProviderRegistry } from './provider-registry';

export const providerRegistry = createProviderRegistry();
const errorMessage = 'SSO is disabled. Its functionnalities cannot be accessed.';

export const getStrategyCallbackURL = (providerName: string) => {
  if (!strapi.ee.features.isEnabled('sso')) {
    throw new Error(errorMessage);
  }

  return `/admin/connect/${providerName}`;
};

export const syncProviderRegistryWithConfig = () => {
  if (!strapi.ee.features.isEnabled('sso')) {
    throw new Error(errorMessage);
  }

  const { providers = [] } = strapi.config.get('admin.auth', {}) as any;

  // The registry is declared as a plain map
  (providerRegistry as ProviderRegistry).registerMany(providers);
};

export const SSOAuthEventsMapper = {
  onSSOAutoRegistration: 'admin.auth.autoRegistration',
};

export default {
  providerRegistry,
  getStrategyCallbackURL,
  syncProviderRegistryWithConfig,
  authEventsMapper: { ...passport.authEventsMapper, ...SSOAuthEventsMapper },
};
