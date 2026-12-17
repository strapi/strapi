import { describe, test, expect, beforeEach, vi, type Mock } from 'vitest';
import type { Context } from 'koa';
import {
  getAccessCookieName,
  getAccessCookiePath,
  getAccessCookieDomain,
  getRefreshCookieOptions,
  getRefreshCookiePath,
  resolveLogoutDeviceId,
  issueSession,
  REFRESH_COOKIE_NAME,
  sessionFamilyOf,
  MFA_TRUST_COOKIE_NAME,
  buildTrustCookieOptions,
  setTrustCookie,
  clearTrustCookie,
} from '../session-auth';
import { DEFAULT_AUTH_COOKIE_NAME } from '../auth-cookie-name';
import { DEFAULT_AUTH_COOKIE_PATH } from '../auth-cookie-path';
import { DEFAULT_AUTH_COOKIE_DOMAIN } from '../auth-cookie-domain';

// URL config as packages/core/core/src/configuration resolves it.
const DEFAULT_URLS = {
  'server.absoluteUrl': 'http://localhost:1337',
  'admin.absoluteUrl': 'http://localhost:1337/admin',
  'admin.path': '/admin',
};

// admin.url: '/dashboard'
const CUSTOM_ADMIN_URL = {
  'server.absoluteUrl': 'http://localhost:1337',
  'admin.absoluteUrl': 'http://localhost:1337/dashboard',
  'admin.path': '/dashboard',
};

// server.url: 'https://example.com/strapi' (a reverse proxy strips the prefix)
const SUBPATH_SERVER_URL = {
  'server.absoluteUrl': 'https://example.com/strapi',
  'admin.absoluteUrl': 'https://example.com/strapi/admin',
  'admin.path': '/admin',
};

const mockConfig = (values: Record<string, unknown>) => {
  global.strapi.config.get = vi.fn((key: string) => values[key]) as any;
};

describe('getAccessCookieName', () => {
  beforeEach(() => {
    global.strapi = {
      config: {
        get: vi.fn(() => undefined),
      },
    } as any;
  });

  test('defaults to jwtToken', () => {
    expect(getAccessCookieName()).toBe(DEFAULT_AUTH_COOKIE_NAME);
  });

  test('uses the admin.auth.cookie.name config', () => {
    global.strapi.config.get = vi.fn((key: string) =>
      key === 'admin.auth.cookie.name' ? 'config_cookie_name' : undefined
    ) as any;

    expect(getAccessCookieName()).toBe('config_cookie_name');
  });

  test('does not read the STRAPI_ADMIN_AUTH_COOKIE_NAME environment variable', () => {
    const ORIGINAL_ENV = process.env;
    process.env = { ...ORIGINAL_ENV, STRAPI_ADMIN_AUTH_COOKIE_NAME: 'env_cookie_name' };

    try {
      expect(getAccessCookieName()).toBe(DEFAULT_AUTH_COOKIE_NAME);
    } finally {
      process.env = ORIGINAL_ENV;
    }
  });
});

describe('getAccessCookiePath', () => {
  beforeEach(() => {
    global.strapi = {
      config: {
        get: vi.fn(() => undefined),
      },
    } as any;
  });

  test('defaults to /admin', () => {
    expect(getAccessCookiePath()).toBe(DEFAULT_AUTH_COOKIE_PATH);
  });

  test('uses the admin.auth.cookie.path config', () => {
    global.strapi.config.get = vi.fn((key: string) =>
      key === 'admin.auth.cookie.path' ? '/strapi-de/admin' : undefined
    ) as any;

    expect(getAccessCookiePath()).toBe('/strapi-de/admin');
  });

  test('follows a custom admin.url so the panel can read its own cookie', () => {
    mockConfig(CUSTOM_ADMIN_URL);

    expect(getAccessCookiePath()).toBe('/dashboard');
  });

  test('includes a server.url subpath, which admin.path leaves out', () => {
    mockConfig(SUBPATH_SERVER_URL);

    expect(getAccessCookiePath()).toBe('/strapi/admin');
  });

  test('includes a server.url subpath in front of a custom admin.url', () => {
    mockConfig({
      'server.absoluteUrl': 'https://example.com/strapi',
      'admin.absoluteUrl': 'https://example.com/strapi/dashboard',
      'admin.path': '/dashboard',
    });

    expect(getAccessCookiePath()).toBe('/strapi/dashboard');
    expect(getRefreshCookiePath()).toBe('/strapi/admin');
  });

  test('uses the root path for an admin panel served from the root of its origin', () => {
    mockConfig({
      'server.absoluteUrl': 'https://api.example.com',
      'admin.absoluteUrl': 'https://admin.example.com',
      'admin.path': '/',
    });

    expect(getAccessCookiePath()).toBe('/');
  });

  test('prefers admin.auth.cookie.path over admin.url', () => {
    mockConfig({ ...CUSTOM_ADMIN_URL, 'admin.auth.cookie.path': '/strapi-de/admin' });

    expect(getAccessCookiePath()).toBe('/strapi-de/admin');
  });

  test('treats a blank admin.auth.cookie.path as unset', () => {
    mockConfig({ ...CUSTOM_ADMIN_URL, 'admin.auth.cookie.path': '  ' });

    expect(getAccessCookiePath()).toBe('/dashboard');
  });
});

describe('getRefreshCookiePath', () => {
  const logWarn = vi.fn();

  beforeEach(() => {
    logWarn.mockReset();
    global.strapi = {
      config: {
        get: vi.fn(() => undefined),
      },
      log: {
        warn: logWarn,
      },
    } as any;
  });

  test('defaults to /admin', () => {
    mockConfig(DEFAULT_URLS);

    expect(getRefreshCookiePath()).toBe('/admin');
    expect(getRefreshCookieOptions().path).toBe('/admin');
  });

  test('stays on the admin API when admin.url is custom, so /admin/access-token receives it', () => {
    mockConfig(CUSTOM_ADMIN_URL);

    expect(getRefreshCookieOptions().path).toBe('/admin');
    expect(getAccessCookiePath()).toBe('/dashboard');
    expect(logWarn).not.toHaveBeenCalled();
  });

  test('follows a server.url subpath, which is where the browser sends admin API requests', () => {
    mockConfig(SUBPATH_SERVER_URL);

    expect(getRefreshCookieOptions().path).toBe('/strapi/admin');
  });

  test('keeps an admin.auth.cookie.path that covers the admin API', () => {
    mockConfig({
      'server.absoluteUrl': 'https://example.com/strapi-de',
      'admin.absoluteUrl': 'https://example.com/strapi-de/admin',
      'admin.path': '/admin',
      'admin.auth.cookie.path': '/strapi-de/admin',
    });

    expect(getRefreshCookieOptions().path).toBe('/strapi-de/admin');
    expect(getAccessCookiePath()).toBe('/strapi-de/admin');
  });

  test('keeps a root admin.auth.cookie.path', () => {
    mockConfig({ ...CUSTOM_ADMIN_URL, 'admin.auth.cookie.path': '/' });

    expect(getRefreshCookieOptions().path).toBe('/');
  });

  test('ignores an admin.auth.cookie.path that does not cover the admin API, and warns once', () => {
    // The workaround documented for a custom admin.url before the access cookie followed it.
    mockConfig({ ...CUSTOM_ADMIN_URL, 'admin.auth.cookie.path': '/dashboard' });

    expect(getRefreshCookieOptions().path).toBe('/admin');
    expect(getRefreshCookieOptions().path).toBe('/admin');
    expect(getAccessCookiePath()).toBe('/dashboard');
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('"/dashboard"'));
  });

  test('matches whole path segments only', () => {
    mockConfig({ ...DEFAULT_URLS, 'admin.auth.cookie.path': '/adm' });

    expect(getRefreshCookiePath()).toBe('/admin');
  });
});

describe('getAccessCookieDomain', () => {
  beforeEach(() => {
    global.strapi = {
      config: {
        get: vi.fn(() => undefined),
      },
    } as any;
  });

  test('defaults to a host-only cookie', () => {
    expect(getAccessCookieDomain()).toBe(DEFAULT_AUTH_COOKIE_DOMAIN);
  });

  test('uses the admin.auth.cookie.domain config', () => {
    global.strapi.config.get = vi.fn((key: string) =>
      key === 'admin.auth.cookie.domain' ? 'strapi.test' : undefined
    ) as any;

    expect(getAccessCookieDomain()).toBe('strapi.test');
  });

  test('falls back to admin.auth.domain', () => {
    global.strapi.config.get = vi.fn((key: string) =>
      key === 'admin.auth.domain' ? 'legacy.strapi.test' : undefined
    ) as any;

    expect(getAccessCookieDomain()).toBe('legacy.strapi.test');
  });

  test('prefers admin.auth.cookie.domain over admin.auth.domain', () => {
    global.strapi.config.get = vi.fn((key: string) => {
      if (key === 'admin.auth.cookie.domain') return 'cookie.strapi.test';
      if (key === 'admin.auth.domain') return 'legacy.strapi.test';
      return undefined;
    }) as any;

    expect(getAccessCookieDomain()).toBe('cookie.strapi.test');
  });
});

describe('getRefreshCookieOptions', () => {
  const logWarn = vi.fn();

  beforeEach(() => {
    logWarn.mockReset();
    global.strapi = {
      config: {
        get: vi.fn(() => undefined),
      },
      log: {
        warn: logWarn,
      },
    } as any;
  });

  test('resolves the domain through the shared helper so it agrees with the access cookie', () => {
    global.strapi.config.get = vi.fn((key: string) =>
      key === 'admin.auth.cookie.domain' ? 'strapi.test' : undefined
    ) as any;

    expect(getRefreshCookieOptions().domain).toBe('strapi.test');
  });

  test('falls back to a host-only cookie and warns via strapi.log when the configured domain is invalid', () => {
    global.strapi.config.get = vi.fn((key: string) =>
      key === 'admin.auth.cookie.domain' ? 'strapi.test:1337' : undefined
    ) as any;

    expect(getRefreshCookieOptions().domain).toBe(DEFAULT_AUTH_COOKIE_DOMAIN);
    expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('strapi.test:1337'));
  });
});

describe('resolveLogoutDeviceId', () => {
  const findOne = vi.fn();
  const logDebug = vi.fn();

  beforeEach(() => {
    findOne.mockReset();
    logDebug.mockReset();
    global.strapi = {
      db: {
        query: vi.fn(() => ({ findOne })),
      },
      log: { debug: logDebug },
    } as any;
  });

  test('falls back to clientDeviceId when sessionId is missing', async () => {
    await expect(resolveLogoutDeviceId('42', undefined, 'client-device')).resolves.toBe(
      'client-device'
    );
    expect(findOne).not.toHaveBeenCalled();
    expect(logDebug).toHaveBeenCalled();
  });

  test('returns the session deviceId when the row is owned by the admin user', async () => {
    findOne.mockResolvedValue({
      userId: '42',
      origin: 'admin',
      deviceId: 'sso-device',
    });

    await expect(resolveLogoutDeviceId('42', 'session-1', 'client-device')).resolves.toBe(
      'sso-device'
    );
    expect(findOne).toHaveBeenCalledWith({ where: { sessionId: 'session-1' } });
  });

  test('falls back when the session is missing or not owned', async () => {
    findOne.mockResolvedValue({
      userId: '99',
      origin: 'admin',
      deviceId: 'other-device',
    });

    await expect(resolveLogoutDeviceId('42', 'session-1', 'client-device')).resolves.toBe(
      'client-device'
    );
    expect(logDebug).toHaveBeenCalled();
  });

  test('falls back when the session origin is not admin', async () => {
    findOne.mockResolvedValue({
      userId: '42',
      origin: 'users-permissions',
      deviceId: 'up-device',
    });

    await expect(resolveLogoutDeviceId('42', 'session-1', 'client-device')).resolves.toBe(
      'client-device'
    );
    expect(logDebug).toHaveBeenCalled();
  });

  test('falls back when the owned session has no deviceId string', async () => {
    findOne.mockResolvedValue({
      userId: '42',
      origin: 'admin',
      deviceId: null,
    });

    await expect(resolveLogoutDeviceId('42', 'session-1', 'client-device')).resolves.toBe(
      'client-device'
    );
  });
});

describe('issueSession', () => {
  const user = { id: 11, email: 'admin@example.com' } as any;
  const sanitizedUser = { id: 11, email: 'admin@example.com' };
  const sanitizeUser = vi.fn(() => sanitizedUser);

  const setStrapi = (sessionManagerFn?: Mock) => {
    global.strapi = {
      config: { get: vi.fn(() => undefined) },
      log: { error: vi.fn(), warn: vi.fn() },
      admin: { services: { user: { sanitizeUser } } },
      ...(sessionManagerFn ? { sessionManager: sessionManagerFn } : {}),
    } as any;
  };

  const buildSessionManager = (overrides: {
    generateRefreshToken?: Mock;
    generateAccessToken?: Mock;
  }) => {
    const generateRefreshToken =
      overrides.generateRefreshToken ??
      vi.fn(() =>
        Promise.resolve({
          token: 'refresh-token',
          sessionId: 'session-1',
          familyId: 'family-1',
          absoluteExpiresAt: undefined,
        })
      );
    const generateAccessToken =
      overrides.generateAccessToken ?? vi.fn(() => Promise.resolve({ token: 'access-token' }));
    const sessionManagerFn = vi.fn(() => ({ generateRefreshToken, generateAccessToken }));

    return { sessionManagerFn, generateRefreshToken, generateAccessToken };
  };

  const buildCtx = (body: Record<string, unknown> = {}) => {
    const cookiesSet = vi.fn();
    const internalServerError = vi.fn();
    const ctx = {
      request: { body, secure: false, headers: {} },
      cookies: { set: cookiesSet },
      internalServerError,
    } as unknown as Context;

    return { ctx, cookiesSet, internalServerError };
  };

  beforeEach(() => {
    sanitizeUser.mockClear();
  });

  test('sets the refresh cookie and returns the access token', async () => {
    const { sessionManagerFn, generateRefreshToken } = buildSessionManager({});
    setStrapi(sessionManagerFn);

    const { ctx, cookiesSet } = buildCtx();

    const issued = await issueSession(ctx, user);

    expect(sessionManagerFn).toHaveBeenCalledWith('admin');
    expect(generateRefreshToken).toHaveBeenCalledWith(
      String(user.id),
      expect.any(String),
      expect.objectContaining({ type: 'session' })
    );
    expect(cookiesSet).toHaveBeenCalledWith(
      REFRESH_COOKIE_NAME,
      'refresh-token',
      expect.any(Object)
    );
    expect(ctx.body).toEqual({
      data: { token: 'access-token', accessToken: 'access-token', user: sanitizedUser },
    });
    expect(sanitizeUser).toHaveBeenCalledWith(user);
    const { metadata } = generateRefreshToken.mock.calls[0][2] as {
      metadata: { familyId?: string; loginAt: string; authMethod?: string };
    };
    // The family is the session manager's, not something the metadata carries
    expect(metadata.familyId).toBeUndefined();
    expect(metadata.loginAt).toEqual(expect.any(String));
    expect(metadata.authMethod).toBeUndefined();
    // The events this login recorded go to the login family the session manager started, which
    // every rotation keeps, rather than the session id a refresh replaces.
    expect(issued).toEqual({ familyId: 'family-1' });
  });

  test('honours rememberMe from the request body by minting a refresh-type session', async () => {
    const { sessionManagerFn, generateRefreshToken } = buildSessionManager({});
    setStrapi(sessionManagerFn);

    const { ctx } = buildCtx({ rememberMe: true });

    await issueSession(ctx, user);

    expect(generateRefreshToken).toHaveBeenCalledWith(
      String(user.id),
      expect.any(String),
      expect.objectContaining({ type: 'refresh' })
    );
  });

  test('lets deviceId/rememberMe options override the request body (reset-password parity)', async () => {
    const { sessionManagerFn, generateRefreshToken } = buildSessionManager({});
    setStrapi(sessionManagerFn);

    // Body asks for rememberMe and carries its own deviceId; the explicit options must win over
    // both, exactly like resetPassword forcing a fresh device id and a session-type cookie.
    const { ctx } = buildCtx({ rememberMe: true, deviceId: 'body-device' });

    await issueSession(ctx, user, { deviceId: 'forced-device', rememberMe: false });

    expect(generateRefreshToken).toHaveBeenCalledWith(
      String(user.id),
      'forced-device',
      expect.objectContaining({ type: 'session' })
    );
  });

  test('falls back to internalServerError when the session manager is unavailable', async () => {
    setStrapi(undefined);

    const { ctx, internalServerError, cookiesSet } = buildCtx();

    await issueSession(ctx, user);

    expect(internalServerError).toHaveBeenCalled();
    expect(cookiesSet).not.toHaveBeenCalled();
    expect(ctx.body).toBeUndefined();
  });

  test('falls back to internalServerError when generateAccessToken errors, after the cookie is already set', async () => {
    const { sessionManagerFn } = buildSessionManager({
      generateAccessToken: vi.fn(() => Promise.resolve({ error: 'boom' } as any)),
    });
    setStrapi(sessionManagerFn);

    const { ctx, internalServerError, cookiesSet } = buildCtx();

    await issueSession(ctx, user);

    expect(cookiesSet).toHaveBeenCalled();
    expect(internalServerError).toHaveBeenCalled();
    expect(ctx.body).toBeUndefined();
  });
});

describe('trust cookie helpers', () => {
  const setStrapi = (config: Record<string, unknown> = {}) => {
    (globalThis as any).strapi = {
      config: { get: vi.fn((key: string) => config[key]) },
      log: { warn: vi.fn() },
    };
  };

  const buildCtx = (secure = false) => {
    const set = vi.fn();
    return { ctx: { cookies: { set }, request: { secure } } as any, set };
  };

  beforeEach(() => {
    setStrapi();
  });

  test('the cookie name is fixed', () => {
    expect(MFA_TRUST_COOKIE_NAME).toBe('strapi_admin_mfa_trust');
  });

  test('buildTrustCookieOptions is the refresh cookie scope with an absolute expiry', () => {
    const expiresAt = new Date(Date.now() + 60_000);

    const options = buildTrustCookieOptions(expiresAt, false);

    expect(options).toMatchObject({
      httpOnly: true,
      path: '/admin',
      sameSite: 'lax',
      overwrite: true,
      expires: expiresAt,
    });
    expect(options.maxAge).toBeGreaterThan(0);
    expect(options.maxAge).toBeLessThanOrEqual(60_000);
  });

  // The trust cookie is read by the admin API (`/admin/login/mfa`), never by the panel, so it
  // takes the refresh cookie's path: a configured path that does not cover the API is ignored
  // in favour of the API path. See `getRefreshCookiePath`.
  test('buildTrustCookieOptions takes the refresh cookie scope, not a panel-only cookie path', () => {
    setStrapi({
      'admin.auth.cookie.path': '/dashboard',
      'admin.auth.cookie.domain': 'example.com',
    });

    const options = buildTrustCookieOptions(new Date(Date.now() + 1_000));

    expect(options.path).toBe('/admin');
    expect(options.domain).toBe('example.com');
  });

  test('buildTrustCookieOptions honours a configured cookie path that covers the admin API', () => {
    setStrapi({ 'admin.auth.cookie.path': '/' });

    expect(buildTrustCookieOptions(new Date(Date.now() + 1_000)).path).toBe('/');
  });

  test('a past expiry yields a zero maxAge rather than a negative one', () => {
    const options = buildTrustCookieOptions(new Date(Date.now() - 1_000));

    expect(options.maxAge).toBe(0);
  });

  test('setTrustCookie writes the raw token under the trust cookie name', () => {
    const { ctx, set } = buildCtx();
    const expiresAt = new Date(Date.now() + 5_000);

    setTrustCookie(ctx, 'raw-token', expiresAt);

    expect(set).toHaveBeenCalledWith(
      MFA_TRUST_COOKIE_NAME,
      'raw-token',
      expect.objectContaining({ httpOnly: true, expires: expiresAt })
    );
  });

  test('clearTrustCookie expires the cookie in the past with the same scope', () => {
    setStrapi({ 'admin.auth.cookie.path': '/' });
    const { ctx, set } = buildCtx();

    clearTrustCookie(ctx);

    expect(set).toHaveBeenCalledWith(
      MFA_TRUST_COOKIE_NAME,
      '',
      expect.objectContaining({ httpOnly: true, path: '/', expires: new Date(0) })
    );
  });
});

describe('sessionFamilyOf', () => {
  test('reads the family from the row and the login facts from the metadata', () => {
    expect(
      sessionFamilyOf({
        sessionId: 'child',
        familyId: 'fam',
        createdAt: new Date('2026-11-04T10:00:00.000Z'),
        metadata: { loginAt: '2026-11-04T09:00:00.000Z', authMethod: 'sso' },
      })
    ).toEqual({ familyId: 'fam', startedAt: new Date('2026-11-04T09:00:00.000Z'), sso: true });
  });

  test('never takes the family from the metadata', () => {
    expect(
      sessionFamilyOf({ sessionId: 'row', familyId: null, metadata: { familyId: 'chosen' } })
        .familyId
    ).toBe('row');
  });

  test('a session from before families existed is its own family', () => {
    const createdAt = new Date('2026-11-04T10:00:00.000Z');
    expect(sessionFamilyOf({ sessionId: 'old', createdAt, metadata: null })).toEqual({
      familyId: 'old',
      startedAt: createdAt,
      sso: false,
    });
  });
});
