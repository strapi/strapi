import { describe, test, expect } from 'vitest';
import routes from '../mfa';
import securitySettingsRoutes from '../security-settings';
import adminRouters from '../index';
import { accountRateLimitKey } from '../../middlewares/mfa-rate-limit';

type RouteEntry = {
  method: string;
  path: string;
  config: { policies: unknown[]; middlewares?: unknown[] };
};

const route = (method: string, path: string): RouteEntry =>
  (routes as unknown as RouteEntry[]).find((r) => r.method === method && r.path === path)!;

// The policies on all six passkey routes, and in particular the exact `hasPermissions` action
// each administrator route carries: nothing else in the package fails if one is dropped.
describe('mfa routes (passkeys)', () => {
  test.each([
    ['POST', '/mfa/passkeys/options'],
    ['POST', '/mfa/passkeys'],
    ['GET', '/mfa/passkeys'],
    ['POST', '/mfa/passkeys/remove'],
  ])('%s %s is gated by the feature flag and authentication only', (method, path) => {
    expect(route(method, path).config.policies).toEqual([
      'admin::isMfaEnabled',
      'admin::isAuthenticatedAdmin',
      'admin::isSessionAuthenticated',
    ]);
  });

  test('GET /mfa/users/:id/passkeys carries admin::users.read', () => {
    expect(route('GET', '/mfa/users/:id/passkeys').config.policies).toEqual([
      'admin::isMfaEnabled',
      'admin::isAuthenticatedAdmin',
      'admin::isSessionAuthenticated',
      { name: 'admin::hasPermissions', config: { actions: ['admin::users.read'] } },
    ]);
  });

  test('POST /mfa/users/:id/passkeys/remove carries admin::users.update', () => {
    expect(route('POST', '/mfa/users/:id/passkeys/remove').config.policies).toEqual([
      'admin::isMfaEnabled',
      'admin::isAuthenticatedAdmin',
      'admin::isSessionAuthenticated',
      { name: 'admin::hasPermissions', config: { actions: ['admin::users.update'] } },
    ]);
  });
});

// The two administrator actions that change another account's factor state. Both lower or
// restore access for somebody else, so both carry the same gate the users API uses for a write.
describe('mfa routes (administrator actions on another user)', () => {
  test.each([
    ['POST', '/mfa/users/:id/unlock'],
    ['POST', '/mfa/users/:id/reset'],
  ])('%s %s carries admin::users.update', (method, path) => {
    expect(route(method, path).config.policies).toEqual([
      'admin::isMfaEnabled',
      'admin::isAuthenticatedAdmin',
      'admin::isSessionAuthenticated',
      { name: 'admin::hasPermissions', config: { actions: ['admin::users.update'] } },
    ]);
  });
});

/**
 * The feature-off gate is one registered policy rather than a guard inside each handler, so what
 * has to be pinned is that every route carries it: a new route added without it is the only way a
 * handler could run while the feature is off, and no handler-level test can see that.
 */
describe('every mfa route is gated by the feature flag', () => {
  test.each((routes as unknown as RouteEntry[]).map((r) => [r.method, r.path] as const))(
    '%s %s carries admin::isMfaEnabled first',
    (method, path) => {
      expect(route(method, path).config.policies[0]).toBe('admin::isMfaEnabled');
    }
  );
});

/**
 * An admin API token acts for its owner but is not an interactive login. Neither the factors, the
 * step-up nor the security settings are its to read or change, so every one of these routes carries
 * the refusal, right after authentication.
 */
describe('every mfa and security settings route refuses an admin API token', () => {
  const all = [
    ...(routes as unknown as RouteEntry[]),
    ...(securitySettingsRoutes as unknown as RouteEntry[]),
  ];

  test.each(all.map((r) => [r.method, r.path] as const))(
    '%s %s carries admin::isSessionAuthenticated after admin::isAuthenticatedAdmin',
    (method, path) => {
      const { policies } = all.find((r) => r.method === method && r.path === path)!.config;
      expect(policies.slice(0, 3)).toEqual([
        'admin::isMfaEnabled',
        'admin::isAuthenticatedAdmin',
        'admin::isSessionAuthenticated',
      ]);
    }
  );

  test('covers the step-up routes', () => {
    expect(route('POST', '/mfa/reauth').config.policies).toContain('admin::isSessionAuthenticated');
    expect(route('POST', '/mfa/reauth/options').config.policies).toContain(
      'admin::isSessionAuthenticated'
    );
  });
});

/**
 * A read behind the login-grade limiter is a bug, not a hardening: five requests per five minutes
 * is spent by one profile visit, and the section renders its "unavailable" error. Only the routes
 * that check a password or a code carry it.
 */
describe('mfa routes (rate limiting)', () => {
  /**
   * Hand-maintained, and the "carries no rate limiter" case below derives its list from this one:
   * a handler that starts verifying a password or a code without being added here gets asserted
   * *unlimited* rather than caught. `/mfa/passkeys/options` was exactly that for one release. The
   * sensitive routes spend a step-up token, which cannot be guessed, so they are not here.
   */
  const CREDENTIAL_ROUTES = [
    // The step-up checks a password, a code or a passkey; its options route sits beside it so a
    // ceremony cannot be started more often than one can be completed
    ['POST', '/mfa/reauth/options'],
    ['POST', '/mfa/reauth'],
    ['POST', '/mfa/enrol/verify'],
  ] as const;

  test.each(CREDENTIAL_ROUTES)('%s %s is rate limited at the default ceiling', (method, path) => {
    // Per account and route pattern, so the `/login` default is the right bound
    expect(route(method, path).config.middlewares).toEqual([
      { name: 'admin::rateLimit', config: { keyGenerator: accountRateLimitKey } },
    ]);
  });

  const isCredentialRoute = (method: string, path: string) =>
    CREDENTIAL_ROUTES.some(([m, p]) => m === method && p === path);

  test.each(
    (routes as unknown as RouteEntry[])
      .filter((r) => !isCredentialRoute(r.method, r.path))
      .map((r) => [r.method, r.path] as const)
  )('%s %s carries no rate limiter', (method, path) => {
    expect(route(method, path).config.middlewares).toBeUndefined();
  });

  test('every GET is free of the limiter', () => {
    const limitedReads = (routes as unknown as RouteEntry[]).filter(
      (r) => r.method === 'GET' && r.config.middlewares !== undefined
    );
    expect(limitedReads).toEqual([]);
  });
});

/**
 * Gating at registration time: with the future flag off the `mfa` router holds no route, so the
 * install has none of the two-factor endpoints, and `/reset-password` is the route on develop.
 */
describe('the two-factor routers follow the future flag', () => {
  type Router = { type: string; routes: RouteEntry[] };
  type RouterCallback = (args: { strapi: unknown }) => Router;

  const strapiWith = (flagOn: boolean) => ({
    features: { future: { isEnabled: (name: string) => name === 'unstableAdminMfa' && flagOn } },
  });
  const build = (key: 'mfa' | 'reset-password', flagOn: boolean) =>
    (adminRouters[key] as unknown as RouterCallback)({ strapi: strapiWith(flagOn) });
  const staticPaths = (adminRouters.admin.routes as unknown as RouteEntry[]).map((r) => r.path);

  test('with the flag off the mfa router is empty', () => {
    expect(build('mfa', false)).toEqual({ type: 'admin', routes: [] });
  });

  test('with the flag on the mfa router holds every two-factor route', () => {
    const paths = build('mfa', true).routes.map((r) => `${r.method} ${r.path}`);

    expect(paths).toEqual(
      expect.arrayContaining([
        'POST /login/mfa',
        'POST /login/mfa/webauthn/options',
        'POST /login/mfa/webauthn',
        'GET /mfa/me',
        'GET /security-settings',
        'PUT /security-settings',
      ])
    );
    for (const r of build('mfa', true).routes) {
      expect(r.config.policies).toContain('admin::isMfaEnabled');
    }
  });

  test('the static admin router holds none of them, whatever the flag', () => {
    expect(
      staticPaths.filter((path) => /^\/(mfa|security-settings|login\/mfa)/.test(path))
    ).toEqual([]);
    expect(staticPaths).not.toContain('/reset-password');
  });

  test.each([
    [false, undefined],
    [true, [{ name: 'admin::mfa-rate-limit', config: { max: 20 } }]],
  ])('with the flag on: %s, /reset-password carries %j', (flagOn, middlewares) => {
    const { routes: resetRoutes } = build('reset-password', flagOn);

    expect(resetRoutes).toHaveLength(1);
    expect(resetRoutes[0].path).toBe('/reset-password');
    expect(resetRoutes[0].config.middlewares).toEqual(middlewares);
  });
});
