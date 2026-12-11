import { accountRateLimitKey } from '../middlewares/mfa-rate-limit';

export default [
  {
    method: 'GET',
    path: '/security-settings',
    handler: 'security-settings.get',
    config: {
      policies: [
        'admin::isMfaEnabled',
        'admin::isAuthenticatedAdmin',
        'admin::isSessionAuthenticated',
        { name: 'admin::hasPermissions', config: { actions: ['admin::security-settings.read'] } },
      ],
    },
  },
  {
    method: 'GET',
    path: '/security-settings/mfa-impact',
    handler: 'security-settings.mfaImpact',
    config: {
      policies: [
        'admin::isMfaEnabled',
        'admin::isAuthenticatedAdmin',
        'admin::isSessionAuthenticated',
        { name: 'admin::hasPermissions', config: { actions: ['admin::security-settings.read'] } },
      ],
    },
  },
  {
    method: 'GET',
    path: '/security-settings/passkeys-impact',
    handler: 'security-settings.passkeysImpact',
    config: {
      policies: [
        'admin::isMfaEnabled',
        'admin::isAuthenticatedAdmin',
        'admin::isSessionAuthenticated',
        { name: 'admin::hasPermissions', config: { actions: ['admin::security-settings.read'] } },
      ],
    },
  },
  {
    method: 'PUT',
    path: '/security-settings',
    handler: 'security-settings.update',
    config: {
      policies: [
        'admin::isMfaEnabled',
        'admin::isAuthenticatedAdmin',
        'admin::isSessionAuthenticated',
        { name: 'admin::hasPermissions', config: { actions: ['admin::security-settings.update'] } },
      ],
      // Rate limited per account, as every write that can lower the account's protection is.
      middlewares: [{ name: 'admin::rateLimit', config: { keyGenerator: accountRateLimitKey } }],
    },
  },
];
