/**
 * `POST /reset-password`. With the two-factor future flag off it is exactly the route on develop.
 * With the flag on, a reset can answer with a second-factor challenge, so it also carries
 * `admin::mfa-rate-limit`, which applies the limiter only while the kill switch leaves the feature
 * on. Keyed on the address alone, hence the higher ceiling.
 */
export const resetPasswordRoutes = (mfaFlagOn: boolean) => [
  {
    method: 'POST',
    path: '/reset-password',
    handler: 'authentication.resetPassword',
    config: mfaFlagOn
      ? { auth: false, middlewares: [{ name: 'admin::mfa-rate-limit', config: { max: 20 } }] }
      : { auth: false },
  },
];
