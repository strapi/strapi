import { accountRateLimitKey } from '../middlewares/mfa-rate-limit';

/**
 * Every route here refuses an admin API token (`admin::isSessionAuthenticated`): the factors and
 * the step-up belong to interactive logins.
 */
const authenticated = (method: string, path: string, handler: string) => ({
  method,
  path,
  handler,
  config: {
    policies: [
      'admin::isMfaEnabled',
      'admin::isAuthenticatedAdmin',
      'admin::isSessionAuthenticated',
    ],
  },
});

/**
 * For the handful of routes that verify a password or a code: the step-up and enrolment
 * verification. Nothing else here is worth a limiter: the rest are already behind a session and a
 * permission, and the sensitive ones spend a step-up token rather than take a secret that could be
 * guessed. Reads in particular must stay off it -- the profile page alone spends
 * several `/mfa/me` calls, so a limited read turns an ordinary visit into a 429.
 *
 * The middleware default, five per five minutes, the same as `/login`. With a session the limiter
 * keys on the account and the route pattern (`accountRateLimitKey`), so colleagues behind one address do
 * not share a bucket and a parameter in the path does not buy a fresh one.
 */
const credentialGuarded = (method: string, path: string, handler: string) => ({
  method,
  path,
  handler,
  config: {
    policies: [
      'admin::isMfaEnabled',
      'admin::isAuthenticatedAdmin',
      'admin::isSessionAuthenticated',
    ],
    middlewares: [{ name: 'admin::rateLimit', config: { keyGenerator: accountRateLimitKey } }],
  },
});

const withPermission = (method: string, path: string, handler: string, action: string) => ({
  method,
  path,
  handler,
  config: {
    policies: [
      'admin::isMfaEnabled',
      'admin::isAuthenticatedAdmin',
      'admin::isSessionAuthenticated',
      { name: 'admin::hasPermissions', config: { actions: [action] } },
    ],
  },
});

export default [
  authenticated('GET', '/mfa/me', 'mfa.me'),
  // Step-up re-authentication: the token every sensitive route below spends
  credentialGuarded('POST', '/mfa/reauth/options', 'mfa.reauthOptions'),
  credentialGuarded('POST', '/mfa/reauth', 'mfa.reauth'),
  authenticated('POST', '/mfa/enrol', 'mfa.enrol'),
  credentialGuarded('POST', '/mfa/enrol/verify', 'mfa.verifyEnrolment'),
  authenticated('POST', '/mfa/recovery-codes', 'mfa.regenerateRecoveryCodes'),
  authenticated('POST', '/mfa/recovery-codes/ack', 'mfa.acknowledgeRecoveryCodes'),
  authenticated('POST', '/mfa/disable', 'mfa.disable'),
  // The authenticator app only; the passkeys stay
  authenticated('POST', '/mfa/totp/remove', 'mfa.removeTotp'),
  authenticated('GET', '/mfa/notices', 'mfa.notices'),
  authenticated('GET', '/mfa/events', 'mfa.recentEvents'),
  authenticated('POST', '/mfa/notices/seen', 'mfa.markNoticesSeen'),
  authenticated('GET', '/mfa/trusted-devices', 'mfa.listTrustedDevices'),
  authenticated('DELETE', '/mfa/trusted-devices', 'mfa.revokeAllTrustedDevices'),
  authenticated('DELETE', '/mfa/trusted-devices/:id', 'mfa.revokeTrustedDevice'),
  // Administrator actions on another user, gated like the users API itself.
  // These three lower another user's protection, so the acting administrator spends a step-up.
  withPermission('POST', '/mfa/users/:id/unlock', 'mfa.unlockUser', 'admin::users.update'),
  withPermission('POST', '/mfa/users/:id/reset', 'mfa.resetUser', 'admin::users.update'),
  withPermission(
    'GET',
    '/mfa/users/:id/trusted-devices',
    'mfa.listUserTrustedDevices',
    'admin::users.read'
  ),
  withPermission(
    'DELETE',
    '/mfa/users/:id/trusted-devices',
    'mfa.revokeUserTrustedDevices',
    'admin::users.update'
  ),
  // The caller's own passkeys. The options route checks the step-up, the register route spends it.
  authenticated('POST', '/mfa/passkeys/options', 'mfa.passkeyRegistrationOptions'),
  authenticated('POST', '/mfa/passkeys', 'mfa.registerPasskey'),
  authenticated('GET', '/mfa/passkeys', 'mfa.listPasskeys'),
  // POST with the id in the body, as the client already sends it
  authenticated('POST', '/mfa/passkeys/remove', 'mfa.deletePasskey'),
  withPermission('GET', '/mfa/users/:id/passkeys', 'mfa.listUserPasskeys', 'admin::users.read'),
  withPermission(
    'POST',
    '/mfa/users/:id/passkeys/remove',
    'mfa.deleteUserPasskeys',
    'admin::users.update'
  ),
];
