/** Ten times the middleware default, because the bucket covers every admin behind a shared
 * address rather than one account (see `/login/mfa` below). */
const MFA_LOGIN_RATE_LIMIT = 50;

/** The second step of a two-factor login. Registered only with the future flag on (`index.ts`). */
export default [
  {
    method: 'POST',
    path: '/login/mfa',
    handler: 'authentication.loginMfa',
    config: {
      policies: ['admin::isMfaEnabled'],
      auth: false,
      // Keyed on the address (the body has no email), so a coarse backstop; the real limits are
      // the per-challenge cap and the per-account window
      middlewares: [{ name: 'admin::rateLimit', config: { max: MFA_LOGIN_RATE_LIMIT } }],
    },
  },
  {
    method: 'POST',
    path: '/login/mfa/webauthn/options',
    handler: 'authentication.loginMfaWebauthnOptions',
    config: {
      policies: ['admin::isMfaEnabled'],
      auth: false,
      // Same as `/login/mfa`, though this evaluates no factor at all.
      middlewares: [{ name: 'admin::rateLimit', config: { max: MFA_LOGIN_RATE_LIMIT } }],
    },
  },
  {
    method: 'POST',
    path: '/login/mfa/webauthn',
    handler: 'authentication.loginMfaWebauthn',
    config: {
      policies: ['admin::isMfaEnabled'],
      auth: false,
      // Same reasoning as `/login/mfa`.
      middlewares: [{ name: 'admin::rateLimit', config: { max: MFA_LOGIN_RATE_LIMIT } }],
    },
  },
];
