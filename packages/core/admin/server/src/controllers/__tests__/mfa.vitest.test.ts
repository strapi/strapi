import { describe, test, expect, afterEach, vi } from 'vitest';
import { errors } from '@strapi/utils';
import createContext from 'unit-test-utils/create-context';
import mfaController from '../mfa';
import { MFA_TRUST_COOKIE_NAME } from '../../../../shared/utils/session-auth';

const setStrapi = (value: object) => {
  (globalThis as any).strapi = value;
};

const DEFAULT_USER = {
  id: 7,
  roles: [],
};

/** What `summariseUser` reports for an account with no two-factor state. */
const NO_SUMMARY = () =>
  Promise.resolve({
    enabledAt: null,
    graceUntil: null,
    lockedAt: null,
    factors: { totp: false, passkeys: 0 },
  });

/**
 * Mirrors `buildCtx` in `authentication.vitest.test.ts` / `session-issuing-paths.vitest.test.ts`: a
 * real `admin::user` row is placed on `ctx.state.user` the way the admin auth strategy does it.
 */
const buildCtx = (
  body: Record<string, unknown> = {},
  userOverrides: Record<string, unknown> = {},
  stateOverrides: Record<string, unknown> = {},
  extra: { cookies?: Record<string, string>; params?: Record<string, string> } = {}
) => {
  const notFound = vi.fn();
  const internalServerError = vi.fn();
  const cookiesSet = vi.fn();
  const ctx = createContext(
    { body, params: extra.params ?? {} },
    {
      state: { user: { ...DEFAULT_USER, ...userOverrides }, ...stateOverrides },
      notFound,
      internalServerError,
      cookies: { get: vi.fn((name: string) => extra.cookies?.[name]), set: cookiesSet },
      request: { query: {}, body, headers: { 'user-agent': 'jest' }, secure: false },
    }
  ) as any;

  return { ctx, notFound, internalServerError, cookiesSet };
};

/**
 * A working strapi double for the paths that reach the session manager (disable): `listSessions`
 * defaults to empty (nothing to invalidate) and `invalidateRefreshToken` resolves, matching
 * `OriginSessionManagerService`'s real shape (`shared/utils/session-auth.ts`'s
 * `getSessionManager` reads `strapi.sessionManager`). `disable` revokes by device
 * (`invalidateRefreshToken(userId, deviceId)`), not by session row: a session row
 * disappearing from `listSessions` (because its refresh token rotated) does not mean the
 * device is gone, only that its *active* row changed shape, and only invalidating by device
 * reaches the rotated row too.
 */
interface FakeSessionEntry {
  sessionId: string;
  userId: string;
  deviceId: string;
  origin: string;
  expiresAt: Date;
}

const buildStrapiWithSessionManager = (mfaOverrides: Record<string, unknown>) => {
  const invalidateRefreshToken = vi.fn(() => Promise.resolve());
  const listSessions = vi.fn((): Promise<FakeSessionEntry[]> => Promise.resolve([]));
  const sessionManagerFn = vi.fn(() => ({
    invalidateRefreshToken,
    listSessions,
  }));
  // A default so every test reaching a successful `disable` doesn't have to supply its own --
  // only the one test asserting on the call needs to read it back off the return value.
  const notify = vi.fn();

  setStrapi({
    sessionManager: sessionManagerFn,
    log: { error: vi.fn(), warn: vi.fn() },
    admin: { services: { mfa: { notify, ...mfaOverrides } } },
  });

  return { invalidateRefreshToken, listSessions, sessionManagerFn, notify };
};

describe('mfa controller', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  // No feature-off cases here: the gate is the `admin::isMfaEnabled` policy, which 404s before
  // any handler runs, so a handler-level test cannot observe it. That every route carries it is
  // pinned in `routes/__tests__/mfa.vitest.test.ts`, the policy's own behaviour in
  // `policies/__tests__/isMfaEnabled.vitest.test.ts`.

  test('GET /mfa/me never returns the secret', async () => {
    const enabledAt = '2026-01-01T00:00:00.000Z';
    const isEnrolled = vi.fn(() => Promise.resolve(true));
    const countUnusedRecoveryCodes = vi.fn(() => Promise.resolve(3));
    const areCodesAcknowledged = vi.fn(() => Promise.resolve(true));
    const isMfaRequiredFor = vi.fn(() => Promise.resolve(false));

    setStrapi({
      admin: {
        services: {
          mfa: {
            isEnabled: vi.fn(() => true),
            isEnrolled,
            countUnusedRecoveryCodes,
            areCodesAcknowledged,
            isMfaRequiredFor,
            summariseUser: vi.fn(() =>
              Promise.resolve({
                enabledAt: new Date(enabledAt),
                graceUntil: null,
                lockedAt: null,
                factors: { totp: true, passkeys: 1 },
              })
            ),
            trustedDeviceSettings: vi.fn(() => Promise.resolve({ enabled: true, days: 30 })),
            passkeysUsable: vi.fn(() => Promise.resolve(true)),
            hasActiveTotp: vi.fn(() => Promise.resolve(true)),
          },
        },
      },
    });

    // A row carrying a field the response must never echo, whatever it is called
    const { ctx } = buildCtx({}, { secret: 'enc:top-secret-ciphertext' });

    await mfaController.me(ctx);

    // An exact match, not a subset match: a mutant that leaks `secret`/`mfaSecret` onto the body
    // alongside these fields would fail `toEqual` even though it would still pass a
    // `toMatchObject` check on the same four keys.
    expect(ctx.body).toEqual({
      data: {
        enabled: true,
        enabledAt,
        recoveryCodesRemaining: 3,
        codesAcknowledged: true,
        required: false,
        graceUntil: null,
        trustedDevicesEnabled: true,
        passkeysEnabled: true,
        hasLocalPassword: false,
        factors: { totp: { enabledAt }, passkeys: 1, passkeysUsable: true },
      },
    });
    expect(JSON.stringify(ctx.body)).not.toContain('top-secret-ciphertext');
  });

  describe('me (enforcement fields)', () => {
    test('reports required and the grace deadline for a required, unenrolled user', async () => {
      const graceUntil = new Date('2026-09-11T10:00:00.000Z');
      const isMfaRequiredFor = vi.fn(() => Promise.resolve(true));
      setStrapi({
        admin: {
          services: {
            mfa: {
              isEnabled: () => true,
              isEnrolled: vi.fn(() => Promise.resolve(false)),
              isMfaRequiredFor,
              summariseUser: vi.fn(() =>
                Promise.resolve({
                  enabledAt: null,
                  graceUntil,
                  lockedAt: null,
                  factors: { totp: false, passkeys: 0 },
                })
              ),
              trustedDeviceSettings: vi.fn(() => Promise.resolve({ enabled: true, days: 30 })),
              passkeysUsable: vi.fn(() => Promise.resolve(true)),
              hasActiveTotp: vi.fn(() => Promise.resolve(true)),
            },
          },
        },
      });
      const { ctx } = buildCtx();

      await mfaController.me(ctx);

      expect(isMfaRequiredFor).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
      expect(ctx.body).toEqual({
        data: {
          enabled: false,
          enabledAt: null,
          recoveryCodesRemaining: 0,
          codesAcknowledged: false,
          required: true,
          graceUntil: '2026-09-11T10:00:00.000Z',
          trustedDevicesEnabled: true,
          passkeysEnabled: true,
          hasLocalPassword: false,
          factors: { totp: null, passkeys: 0, passkeysUsable: true },
        },
      });
    });

    test('reports required: false and graceUntil: null when nothing applies', async () => {
      setStrapi({
        admin: {
          services: {
            mfa: {
              isEnabled: () => true,
              isEnrolled: vi.fn(() => Promise.resolve(false)),
              isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
              summariseUser: vi.fn(NO_SUMMARY),
              trustedDeviceSettings: vi.fn(() => Promise.resolve({ enabled: true, days: 30 })),
              passkeysUsable: vi.fn(() => Promise.resolve(true)),
              hasActiveTotp: vi.fn(() => Promise.resolve(true)),
            },
          },
        },
      });
      const { ctx } = buildCtx();

      await mfaController.me(ctx);

      expect(ctx.body.data).toEqual(expect.objectContaining({ required: false, graceUntil: null }));
    });

    test('reports trustedDevicesEnabled: false when the organisation does not offer trust', async () => {
      setStrapi({
        admin: {
          services: {
            mfa: {
              isEnabled: () => true,
              isEnrolled: vi.fn(() => Promise.resolve(false)),
              isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
              summariseUser: vi.fn(NO_SUMMARY),
              trustedDeviceSettings: vi.fn(() => Promise.resolve({ enabled: false, days: 30 })),
              passkeysUsable: vi.fn(() => Promise.resolve(true)),
              hasActiveTotp: vi.fn(() => Promise.resolve(true)),
            },
          },
        },
      });
      const { ctx } = buildCtx();

      await mfaController.me(ctx);

      expect((ctx.body as any).data.trustedDevicesEnabled).toBe(false);
    });

    test('reports passkeysEnabled: false when the organisation has turned passkeys off', async () => {
      setStrapi({
        admin: {
          services: {
            mfa: {
              isEnabled: () => true,
              isEnrolled: vi.fn(() => Promise.resolve(false)),
              isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
              summariseUser: vi.fn(NO_SUMMARY),
              trustedDeviceSettings: vi.fn(() => Promise.resolve({ enabled: true, days: 30 })),
              passkeysUsable: vi.fn(() => Promise.resolve(false)),
            },
          },
        },
      });
      const { ctx } = buildCtx();

      await mfaController.me(ctx);

      expect(ctx.body.data.passkeysEnabled).toBe(false);
    });

    // The RP half of `passkeysUsable` is pinned in the service tests. This pins what an account
    // whose only factor is a passkey sees once the organisation turns passkeys off: still
    // enrolled, its passkey counted, and nothing saying the passkey works.
    test('reports a passkey-only account as enrolled, with its kept passkeys not usable', async () => {
      const hasActiveTotp = vi.fn(() => Promise.resolve(false));
      setStrapi({
        admin: {
          services: {
            mfa: {
              isEnabled: () => true,
              isEnrolled: vi.fn(() => Promise.resolve(true)),
              isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
              countUnusedRecoveryCodes: vi.fn(() => Promise.resolve(10)),
              areCodesAcknowledged: vi.fn(() => Promise.resolve(true)),
              summariseUser: vi.fn(() =>
                Promise.resolve({
                  enabledAt: new Date('2026-01-01T00:00:00.000Z'),
                  graceUntil: null,
                  lockedAt: null,
                  factors: { totp: false, passkeys: 2 },
                })
              ),
              trustedDeviceSettings: vi.fn(() => Promise.resolve({ enabled: true, days: 30 })),
              passkeysUsable: vi.fn(() => Promise.resolve(false)),
              hasActiveTotp,
            },
          },
        },
      });
      const { ctx } = buildCtx();

      await mfaController.me(ctx);

      expect(hasActiveTotp).toHaveBeenCalledWith('7');
      expect(ctx.body.data).toEqual(
        expect.objectContaining({
          enabled: true,
          passkeysEnabled: false,
          factors: { totp: null, passkeys: 2, passkeysUsable: false },
        })
      );
    });

    // `PasskeysCard` reads this to know whether the server's
    // password-less exemption in `updateSettings` could ever apply to the caller. `ctx.state.user`
    // is the raw `admin::user` row (see `strategies/admin.ts`), so a hashed password on the row
    // must be reported as `true`, and its absence (the SSO-only shape) as `false`.
    test('reports hasLocalPassword from the actor row, not just its presence in the default fixture', async () => {
      setStrapi({
        admin: {
          services: {
            mfa: {
              isEnabled: () => true,
              isEnrolled: vi.fn(() => Promise.resolve(false)),
              isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
              summariseUser: vi.fn(NO_SUMMARY),
              trustedDeviceSettings: vi.fn(() => Promise.resolve({ enabled: true, days: 30 })),
              passkeysUsable: vi.fn(() => Promise.resolve(true)),
              hasActiveTotp: vi.fn(() => Promise.resolve(true)),
            },
          },
        },
      });

      const { ctx: withPassword } = buildCtx({}, { password: 'hashed' });
      await mfaController.me(withPassword);
      expect(withPassword.body.data.hasLocalPassword).toBe(true);

      const { ctx: withoutPassword } = buildCtx({}, { password: null });
      await mfaController.me(withoutPassword);
      expect(withoutPassword.body.data.hasLocalPassword).toBe(false);
    });
  });

  test('enrol requires the current password', async () => {
    const beginEnrolment = vi.fn();
    setStrapi({ admin: { services: { mfa: { isEnabled: vi.fn(() => true), beginEnrolment } } } });

    const { ctx } = buildCtx({});

    await expect(mfaController.enrol(ctx)).rejects.toMatchObject({ name: 'ValidationError' });
    expect(beginEnrolment).not.toHaveBeenCalled();
  });

  test('enrol/verify returns recovery codes exactly once, and notifies of the change', async () => {
    const completeEnrolment = vi.fn(() =>
      Promise.resolve({ recoveryCodes: ['AAAAA-BBBBB', 'CCCCC-DDDDD'], replaced: false })
    );
    const recordEvent = vi.fn(() => Promise.resolve());
    const notify = vi.fn();

    setStrapi({
      admin: {
        services: {
          mfa: { isEnabled: vi.fn(() => true), completeEnrolment, recordEvent, notify },
        },
      },
    });

    const { ctx } = buildCtx({ code: '123456' });

    await mfaController.verifyEnrolment(ctx);

    expect(completeEnrolment).toHaveBeenCalledWith('7', '123456');
    expect(ctx.body).toEqual({
      data: { recoveryCodes: ['AAAAA-BBBBB', 'CCCCC-DDDDD'], replaced: false },
    });
    expect(recordEvent).toHaveBeenCalledWith('7', 'enabled', expect.any(Object), { seen: true });
    // Notified after being recorded: `notify` is the eventHub/best-effort-email half,
    // `recordEvent` is the in-app notice feed -- both run, in that order.
    expect(notify).toHaveBeenCalledWith('7', 'enabled');
    expect(recordEvent.mock.invocationCallOrder[0]).toBeLessThan(
      notify.mock.invocationCallOrder[0]
    );
  });

  test('a second call to enrol/verify does not return codes again', async () => {
    // A real second call fails: the account is already enrolled and the TOTP step was already
    // consumed on the first call, so `completeEnrolment` rejects exactly as it does at the
    // service layer. The controller must not paper over that with a second set of codes.
    const completeEnrolment = vi
      .fn()
      .mockResolvedValueOnce({ recoveryCodes: ['AAAAA-BBBBB'], replaced: false })
      .mockRejectedValueOnce(new errors.ValidationError('Invalid code'));
    const recordEvent = vi.fn(() => Promise.resolve());
    const notify = vi.fn();

    setStrapi({
      admin: {
        services: {
          mfa: { isEnabled: vi.fn(() => true), completeEnrolment, recordEvent, notify },
        },
      },
    });

    const { ctx: firstCtx } = buildCtx({ code: '123456' });
    await mfaController.verifyEnrolment(firstCtx);
    expect(firstCtx.body).toEqual({ data: { recoveryCodes: ['AAAAA-BBBBB'], replaced: false } });

    const { ctx: secondCtx } = buildCtx({ code: '123456' });
    await expect(mfaController.verifyEnrolment(secondCtx)).rejects.toMatchObject({
      name: 'ValidationError',
    });
    expect(secondCtx.body).toBeUndefined();
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  test('enrol forwards a trimmed code so an enrolled user can start a replacement', async () => {
    const beginEnrolment = vi.fn(() => Promise.resolve({ secret: 's', otpauthUri: 'otpauth://x' }));
    setStrapi({ admin: { services: { mfa: { isEnabled: () => true, beginEnrolment } } } });
    const { ctx } = buildCtx({ password: 'pw', code: ' 123456 ' });

    await mfaController.enrol(ctx);

    expect(beginEnrolment).toHaveBeenCalledWith('7', 'pw', '123456');
  });

  test('verifyEnrolment records authenticator_replaced when the service reports a replacement', async () => {
    const recordEvent = vi.fn(() => Promise.resolve());
    const notify = vi.fn();
    const completeEnrolment = vi.fn(() =>
      Promise.resolve({ recoveryCodes: ['A'], replaced: true })
    );
    setStrapi({
      admin: {
        services: { mfa: { isEnabled: () => true, completeEnrolment, recordEvent, notify } },
      },
    });
    const { ctx } = buildCtx({ code: '123456' });

    await mfaController.verifyEnrolment(ctx);

    expect(recordEvent).toHaveBeenCalledWith('7', 'authenticator_replaced', expect.any(Object), {
      seen: false,
    });
    expect(notify).toHaveBeenCalledWith('7', 'authenticator_replaced');
    expect(ctx.body).toEqual({ data: { recoveryCodes: ['A'], replaced: true } });
  });

  // The user just set it up themselves; a notice about it at every later login was noise.
  test('verifyEnrolment records a first enrolment as already seen', async () => {
    const recordEvent = vi.fn(() => Promise.resolve());
    const notify = vi.fn();
    const completeEnrolment = vi.fn(() =>
      Promise.resolve({ recoveryCodes: ['A'], replaced: false })
    );
    setStrapi({
      admin: {
        services: { mfa: { isEnabled: () => true, completeEnrolment, recordEvent, notify } },
      },
    });
    const { ctx } = buildCtx({ code: '123456' });

    await mfaController.verifyEnrolment(ctx);

    expect(recordEvent).toHaveBeenCalledWith('7', 'enabled', expect.any(Object), { seen: true });
    // Still emailed and audited.
    expect(notify).toHaveBeenCalledWith('7', 'enabled');
  });

  test('disable requires both the password and a valid code', async () => {
    const assertPasswordAndFactor = vi.fn(() =>
      Promise.reject(new errors.ValidationError('Invalid credentials'))
    );
    const disableFn = vi.fn();
    const recordEvent = vi.fn();
    const { invalidateRefreshToken, listSessions } = buildStrapiWithSessionManager({
      isEnabled: vi.fn(() => true),
      isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
      assertPasswordAndFactor,
      disable: disableFn,
      recordEvent,
    });

    // Missing code entirely -- rejected by the validator before the service is even reached.
    const { ctx: missingCodeCtx } = buildCtx({ password: 'Password123' });
    await expect(mfaController.disable(missingCodeCtx)).rejects.toMatchObject({
      name: 'ValidationError',
    });
    expect(assertPasswordAndFactor).not.toHaveBeenCalled();

    // Missing password entirely -- same.
    const { ctx: missingPasswordCtx } = buildCtx({ code: '123456' });
    await expect(mfaController.disable(missingPasswordCtx)).rejects.toMatchObject({
      name: 'ValidationError',
    });
    expect(assertPasswordAndFactor).not.toHaveBeenCalled();

    // Both present, but the shared re-auth gate rejects: nothing past it may run.
    const { ctx } = buildCtx({ password: 'wrong', code: '123456' });
    await expect(mfaController.disable(ctx)).rejects.toMatchObject({
      name: 'ValidationError',
      message: 'Invalid credentials',
    });
    expect(disableFn).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
    expect(invalidateRefreshToken).not.toHaveBeenCalled();
    expect(listSessions).not.toHaveBeenCalled();
  });

  test('disable returns 500 and touches nothing when the session manager is unavailable', async () => {
    // Checked before `assertPasswordAndFactor` runs: a broken deployment must not be allowed to
    // spend the caller's password/code attempt, or actually disable two-factor authentication,
    // only to then discover it cannot evict sessions.
    const assertPasswordAndFactor = vi.fn();
    const disableFn = vi.fn();
    const recordEvent = vi.fn();

    setStrapi({
      log: { error: vi.fn() },
      admin: {
        services: {
          mfa: {
            isEnabled: vi.fn(() => true),
            isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
            assertPasswordAndFactor,
            disable: disableFn,
            recordEvent,
          },
        },
      },
      // No `sessionManager` at all.
    });

    const { ctx, internalServerError } = buildCtx({ password: 'Password123', code: '123456' });

    await mfaController.disable(ctx);

    expect(internalServerError).toHaveBeenCalled();
    expect(assertPasswordAndFactor).not.toHaveBeenCalled();
    expect(disableFn).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
    expect(ctx.status).not.toBe(204);
  });

  /** A `SessionEntry` fixture row, sharing the shape `listSessions` really returns. */
  const sessionRow = (sessionId: string, deviceId: string) => ({
    sessionId,
    userId: '7',
    deviceId,
    origin: 'admin',
    expiresAt: new Date(),
  });

  describe('removeTotp', () => {
    const setup = (overrides: Record<string, unknown> = {}) => {
      const assertPasswordAndFactor = vi.fn(() => Promise.resolve());
      const removeTotp = vi.fn(() => Promise.resolve({ lastFactor: false }));
      const recordEvent = vi.fn(() => Promise.resolve());
      const isMfaRequiredFor = vi.fn(() => Promise.resolve(true));
      const doubles = buildStrapiWithSessionManager({
        isEnabled: vi.fn(() => true),
        isMfaRequiredFor,
        isTotpLastFactor: vi.fn(() => Promise.resolve(false)),
        assertTotpRemovable: vi.fn(() => Promise.resolve()),
        assertPasswordAndFactor,
        removeTotp,
        recordEvent,
        ...overrides,
      });
      return { ...doubles, assertPasswordAndFactor, removeTotp, recordEvent, isMfaRequiredFor };
    };

    test('keeps the passkeys, even on a required account, and records the removal', async () => {
      const { assertPasswordAndFactor, removeTotp, recordEvent, notify, invalidateRefreshToken } =
        setup();
      const { ctx } = buildCtx({ password: 'Password123', code: '123456' });

      await mfaController.removeTotp(ctx);

      expect(assertPasswordAndFactor).toHaveBeenCalledWith('7', 'Password123', '123456');
      // The service decides the last factor again inside its transaction, told the account is required
      expect(removeTotp).toHaveBeenCalledWith('7', { required: true });
      expect(recordEvent).toHaveBeenCalledWith('7', 'authenticator_removed', expect.any(Object));
      expect(notify).toHaveBeenCalledWith('7', 'authenticator_removed');
      // Not a disable: nobody is signed out
      expect(invalidateRefreshToken).not.toHaveBeenCalled();
      expect(ctx.status).toBe(204);
    });

    test('as the last factor of a required account it is refused before anything is spent', async () => {
      const { assertPasswordAndFactor, removeTotp } = setup({
        isTotpLastFactor: vi.fn(() => Promise.resolve(true)),
      });
      const { ctx } = buildCtx({ password: 'Password123', code: '123456' });

      await expect(mfaController.removeTotp(ctx)).rejects.toMatchObject({
        details: { code: 'MFA_REQUIRED' },
      });
      expect(assertPasswordAndFactor).not.toHaveBeenCalled();
      expect(removeTotp).not.toHaveBeenCalled();
    });

    test('as the last factor it is a disable: other devices signed out, disabled recorded', async () => {
      const { recordEvent, notify, invalidateRefreshToken } = setup({
        isTotpLastFactor: vi.fn(() => Promise.resolve(true)),
        isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
        removeTotp: vi.fn(() => Promise.resolve({ lastFactor: true })),
      });
      const { ctx } = buildCtx({ password: 'Password123', code: '123456' });

      await mfaController.removeTotp(ctx);

      expect(invalidateRefreshToken).toHaveBeenCalledWith('7');
      expect(recordEvent).toHaveBeenCalledWith('7', 'disabled', expect.any(Object));
      expect(notify).toHaveBeenCalledWith('7', 'disabled');
    });

    test('passkeys that cannot be used are refused before a code is spent', async () => {
      const { assertPasswordAndFactor, removeTotp } = setup({
        assertTotpRemovable: vi.fn(() =>
          Promise.reject(
            new errors.ValidationError('Your passkeys cannot be used to log in right now.', {
              code: 'MFA_TOTP_ONLY_USABLE_FACTOR',
            })
          )
        ),
      });
      const { ctx } = buildCtx({ password: 'Password123', code: '123456' });

      await expect(mfaController.removeTotp(ctx)).rejects.toMatchObject({
        details: { code: 'MFA_TOTP_ONLY_USABLE_FACTOR' },
      });
      expect(assertPasswordAndFactor).not.toHaveBeenCalled();
      expect(removeTotp).not.toHaveBeenCalled();
    });

    test('a body without the code never reaches the service', async () => {
      const { assertPasswordAndFactor, removeTotp } = setup();
      const { ctx } = buildCtx({ password: 'Password123' });

      await expect(mfaController.removeTotp(ctx)).rejects.toMatchObject({
        name: 'ValidationError',
      });
      expect(assertPasswordAndFactor).not.toHaveBeenCalled();
      expect(removeTotp).not.toHaveBeenCalled();
    });
  });

  test("disable invalidates the user's other devices, but not the one making this request", async () => {
    const assertPasswordAndFactor = vi.fn(() => Promise.resolve());
    const disableFn = vi.fn(() => Promise.resolve());
    const recordEvent = vi.fn(() => Promise.resolve());
    const { invalidateRefreshToken, listSessions, sessionManagerFn, notify } =
      buildStrapiWithSessionManager({
        isEnabled: vi.fn(() => true),
        isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
        assertPasswordAndFactor,
        disable: disableFn,
        recordEvent,
      });
    listSessions.mockImplementation(() =>
      Promise.resolve([
        sessionRow('current-session', 'device-current'),
        sessionRow('other-session-1', 'device-1'),
        sessionRow('other-session-2', 'device-2'),
      ])
    );

    // `ctx.state.session` mirrors what the admin auth strategy sets from the access token
    // backing this very request (`strategies/admin.ts`).
    const { ctx } = buildCtx(
      { password: 'Password123', code: '123456' },
      {},
      { session: { id: 'current-session' } }
    );

    await mfaController.disable(ctx);

    expect(assertPasswordAndFactor).toHaveBeenCalledWith('7', 'Password123', '123456');
    expect(disableFn).toHaveBeenCalledWith('7');
    expect(recordEvent).toHaveBeenCalledWith('7', 'disabled', expect.any(Object));
    expect(notify).toHaveBeenCalledWith('7', 'disabled');
    expect(sessionManagerFn).toHaveBeenCalledWith('admin');
    expect(listSessions).toHaveBeenCalledWith('7');
    // One call per other device -- not per session row, and each one carries a deviceId.
    expect(invalidateRefreshToken).toHaveBeenCalledTimes(2);
    expect(invalidateRefreshToken).toHaveBeenCalledWith('7', 'device-1');
    expect(invalidateRefreshToken).toHaveBeenCalledWith('7', 'device-2');
    // The property that matters: the device making this very request must survive, and eviction
    // is never done "for everyone" (a call with no deviceId), which would take the caller's own
    // device down too.
    expect(invalidateRefreshToken).not.toHaveBeenCalledWith('7', 'device-current');
    expect(invalidateRefreshToken).not.toHaveBeenCalledWith('7');
    expect(ctx.status).toBe(204);
  });

  test('disable evicts the other devices before recording the event, so a failed write leaves no stale session', async () => {
    const recordEvent = vi.fn(() => Promise.reject(new Error('event write failed')));
    const { invalidateRefreshToken, listSessions, notify } = buildStrapiWithSessionManager({
      isEnabled: vi.fn(() => true),
      isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
      assertPasswordAndFactor: vi.fn(() => Promise.resolve()),
      disable: vi.fn(() => Promise.resolve()),
      recordEvent,
    });
    listSessions.mockImplementation(() =>
      Promise.resolve([
        sessionRow('current-session', 'device-current'),
        sessionRow('other-session', 'device-other'),
      ])
    );
    const { ctx } = buildCtx(
      { password: 'Password123', code: '123456' },
      {},
      { session: { id: 'current-session' } }
    );

    await expect(mfaController.disable(ctx)).rejects.toThrow('event write failed');

    expect(invalidateRefreshToken).toHaveBeenCalledWith('7', 'device-other');
    expect(invalidateRefreshToken.mock.invocationCallOrder[0]).toBeLessThan(
      recordEvent.mock.invocationCallOrder[0]
    );
    expect(notify).not.toHaveBeenCalled();
  });

  test('two other sessions sharing one device are invalidated with a single call', async () => {
    const assertPasswordAndFactor = vi.fn(() => Promise.resolve());
    const disableFn = vi.fn(() => Promise.resolve());
    const recordEvent = vi.fn(() => Promise.resolve());
    const { invalidateRefreshToken, listSessions } = buildStrapiWithSessionManager({
      isEnabled: vi.fn(() => true),
      isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
      assertPasswordAndFactor,
      disable: disableFn,
      recordEvent,
    });
    listSessions.mockImplementation(() =>
      Promise.resolve([
        sessionRow('current-session', 'device-current'),
        // Two distinct session rows, the same device -- exactly the shape a rotated-then-active
        // pair would never produce (`listSessions` only ever returns the active one), but this
        // proves the de-duplication holds regardless of how two rows for one device arise.
        sessionRow('other-session-1', 'device-shared'),
        sessionRow('other-session-2', 'device-shared'),
      ])
    );

    const { ctx } = buildCtx(
      { password: 'Password123', code: '123456' },
      {},
      { session: { id: 'current-session' } }
    );

    await mfaController.disable(ctx);

    expect(invalidateRefreshToken).toHaveBeenCalledTimes(1);
    expect(invalidateRefreshToken).toHaveBeenCalledWith('7', 'device-shared');
    expect(ctx.status).toBe(204);
  });

  test('disable falls back to evicting every device when the current session cannot be identified', async () => {
    const assertPasswordAndFactor = vi.fn(() => Promise.resolve());
    const disableFn = vi.fn(() => Promise.resolve());
    const recordEvent = vi.fn(() => Promise.resolve());
    const { invalidateRefreshToken, listSessions } = buildStrapiWithSessionManager({
      isEnabled: vi.fn(() => true),
      isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
      assertPasswordAndFactor,
      disable: disableFn,
      recordEvent,
    });

    // No `session` on `ctx.state` -- fails closed rather than guessing which device is current.
    const { ctx } = buildCtx({ password: 'Password123', code: '123456' });

    await mfaController.disable(ctx);

    expect(listSessions).not.toHaveBeenCalled();
    expect(invalidateRefreshToken).toHaveBeenCalledWith('7');
    expect(ctx.status).toBe(204);
  });

  test('disable falls back to evicting every device when the caller session is not in the list', async () => {
    const assertPasswordAndFactor = vi.fn(() => Promise.resolve());
    const disableFn = vi.fn(() => Promise.resolve());
    const recordEvent = vi.fn(() => Promise.resolve());
    const { invalidateRefreshToken, listSessions } = buildStrapiWithSessionManager({
      isEnabled: vi.fn(() => true),
      isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
      assertPasswordAndFactor,
      disable: disableFn,
      recordEvent,
    });
    listSessions.mockImplementation(() =>
      Promise.resolve([sessionRow('some-other-session', 'device-1')])
    );

    // `ctx.state.session.id` names a session that `listSessions` no longer returns -- e.g. it was
    // revoked between the access-token check and this call. Fails closed rather than guessing.
    const { ctx } = buildCtx(
      { password: 'Password123', code: '123456' },
      {},
      { session: { id: 'stale-session' } }
    );

    await mfaController.disable(ctx);

    expect(listSessions).toHaveBeenCalledWith('7');
    expect(invalidateRefreshToken).toHaveBeenCalledWith('7');
    expect(ctx.status).toBe(204);
  });

  test('disable is refused with MFA_REQUIRED while the caller is required, before any attempt is spent', async () => {
    const assertPasswordAndFactor = vi.fn();
    // `buildStrapiWithSessionManager` calls `setStrapi` itself -- see its definition above.
    buildStrapiWithSessionManager({
      isEnabled: () => true,
      isMfaRequiredFor: vi.fn(() => Promise.resolve(true)),
      assertPasswordAndFactor,
    });
    const { ctx } = buildCtx({ password: 'pw', code: '123456' });

    await expect(mfaController.disable(ctx)).rejects.toMatchObject({
      details: { code: 'MFA_REQUIRED' },
    });
    expect(assertPasswordAndFactor).not.toHaveBeenCalled();
  });

  test('regenerating codes requires both the password and a valid code', async () => {
    const assertPasswordAndFactor = vi.fn(() =>
      Promise.reject(new errors.ValidationError('Invalid code'))
    );
    const issueRecoveryCodes = vi.fn();

    setStrapi({
      admin: {
        services: {
          mfa: { isEnabled: vi.fn(() => true), assertPasswordAndFactor, issueRecoveryCodes },
        },
      },
    });

    // Missing code entirely -- rejected before the service is reached.
    const { ctx: missingCodeCtx } = buildCtx({ password: 'Password123' });
    await expect(mfaController.regenerateRecoveryCodes(missingCodeCtx)).rejects.toMatchObject({
      name: 'ValidationError',
    });
    expect(assertPasswordAndFactor).not.toHaveBeenCalled();

    // Both present, but the shared gate rejects the code -- no new codes are issued.
    const { ctx } = buildCtx({ password: 'Password123', code: '000000' });
    await expect(mfaController.regenerateRecoveryCodes(ctx)).rejects.toMatchObject({
      name: 'ValidationError',
      message: 'Invalid code',
    });
    expect(issueRecoveryCodes).not.toHaveBeenCalled();
  });

  test('regenerating codes records a recovery_codes_regenerated event, not the acknowledgement marker', async () => {
    const assertPasswordAndFactor = vi.fn(() => Promise.resolve());
    const issueRecoveryCodes = vi.fn(() => Promise.resolve(['aaaa-bbbb']));
    const recordEvent = vi.fn(() => Promise.resolve(1));
    const notify = vi.fn();
    setStrapi({
      admin: {
        services: {
          mfa: {
            isEnabled: vi.fn(() => true),
            assertPasswordAndFactor,
            issueRecoveryCodes,
            recordEvent,
            notify,
          },
        },
      },
    });
    const { ctx } = buildCtx({ password: 'Password123', code: '123456' }, { id: 7 });

    await mfaController.regenerateRecoveryCodes(ctx);

    expect(recordEvent).toHaveBeenCalledWith('7', 'recovery_codes_regenerated');
    expect(notify).toHaveBeenCalledWith('7', 'recovery_codes_regenerated');
    expect(ctx.body).toEqual({ data: { recoveryCodes: ['aaaa-bbbb'] } });
  });

  test("events lists the account's history, scoped to the caller and their session", async () => {
    const recentEvents = vi.fn(() => Promise.resolve([]));
    setStrapi({
      admin: { services: { mfa: { isEnabled: vi.fn(() => true), recentEvents } } },
    });
    const { ctx } = buildCtx({}, { id: 7 }, { session: { id: 'session-a' } });

    await mfaController.recentEvents(ctx);

    expect(recentEvents).toHaveBeenCalledWith('7', 'session-a');
    expect(ctx.body).toEqual({ data: [] });
  });

  test("notices leaves out what the caller's own session did", async () => {
    const unseenEvents = vi.fn(() => Promise.resolve([]));
    setStrapi({
      admin: { services: { mfa: { isEnabled: vi.fn(() => true), unseenEvents } } },
    });
    const { ctx } = buildCtx({}, { id: 7 }, { session: { id: 'session-a' } });

    await mfaController.notices(ctx);

    expect(unseenEvents).toHaveBeenCalledWith('7', 'session-a');
  });

  test('notices/seen only marks the calling user rows', async () => {
    const markEventsSeen = vi.fn(() => Promise.resolve());
    setStrapi({
      admin: { services: { mfa: { isEnabled: vi.fn(() => true), markEventsSeen } } },
    });

    const { ctx } = buildCtx({ ids: [101, 202] }, { id: 7 }, { session: { id: 'session-a' } });

    await mfaController.markNoticesSeen(ctx);

    // Scoped by the id the auth strategy put on `ctx.state.user`, never by anything the request
    // body could carry, and never touching what the caller's own session did.
    expect(markEventsSeen).toHaveBeenCalledWith('7', [101, 202], 'session-a');
    expect(ctx.status).toBe(204);

    // A body that tries to smuggle a different owner in is rejected outright: `.noUnknown()` on
    // the validator has no `userId` field to accept, so this never reaches the service at all --
    // the actual cross-user isolation (a foreign id inside `ids` is left untouched) is proven at
    // the service layer in `services/__tests__/mfa.vitest.test.ts`, against real rows.
    markEventsSeen.mockClear();
    const { ctx: injectionAttemptCtx } = buildCtx({ ids: [101], userId: 'someone-else' });
    await expect(mfaController.markNoticesSeen(injectionAttemptCtx)).rejects.toMatchObject({
      name: 'ValidationError',
    });
    expect(markEventsSeen).not.toHaveBeenCalled();
  });

  describe('unlockUser', () => {
    const build = (unlockResult: boolean, userExists = true) => {
      const unlock = vi.fn(() => Promise.resolve(unlockResult));
      const findOne = vi.fn(() => Promise.resolve(userExists ? { id: 3, roles: [] } : null));
      const assertActorReauth = vi.fn(() => Promise.resolve());
      setStrapi({
        admin: {
          services: {
            mfa: { isEnabled: () => true, unlock, assertActorReauth },
            user: { findOne },
          },
        },
      });
      const notFound = vi.fn();
      const badRequest = vi.fn();
      const ctx = createContext(
        {},
        {
          state: { user: { id: 7, roles: [] } },
          params: { id: '3' },
          notFound,
          badRequest,
          request: { query: {}, body: {} },
        }
      ) as any;
      return { ctx, unlock, notFound, badRequest };
    };

    test('unlocks and answers 204 with the acting admin recorded', async () => {
      const { ctx, unlock } = build(true);
      await mfaController.unlockUser(ctx);
      expect(unlock).toHaveBeenCalledWith('3', { byUserId: '7' });
      expect(ctx.status).toBe(204);
    });

    test('400 when the user is not locked', async () => {
      const { ctx, badRequest } = build(false);
      await mfaController.unlockUser(ctx);
      expect(badRequest).toHaveBeenCalledWith('This account is not locked');
      expect(ctx.status).not.toBe(204);
    });

    test('404 when the user does not exist', async () => {
      const { ctx, unlock, notFound } = build(false, false);
      await mfaController.unlockUser(ctx);
      expect(notFound).toHaveBeenCalledWith('User does not exist');
      expect(unlock).not.toHaveBeenCalled();
      expect(ctx.status).not.toBe(204);
    });
  });

  /** Decision A: an administrator lowering *another* user's protection re-authenticates, and only a
   * super admin may do it to a super admin. Shared by unlock, reset and removing passkeys. */
  describe('administrator actions on another user', () => {
    const SUPER = { id: 1, code: 'strapi-super-admin' };
    const EDITOR = { id: 2, code: 'strapi-editor' };

    const build = (options: {
      actorRoles: unknown[];
      targetRoles: unknown[];
      reauthFails?: boolean;
    }) => {
      const unlock = vi.fn(() => Promise.resolve(true));
      const resetUser = vi.fn(() => Promise.resolve());
      const clearPasskeys = vi.fn(() => Promise.resolve({ count: 0, lastFactor: false }));
      const assertActorReauth = vi.fn(() =>
        options.reauthFails ? Promise.reject(new Error('Invalid credentials')) : Promise.resolve()
      );
      const findOne = vi.fn(() => Promise.resolve({ id: 3, roles: options.targetRoles }));
      setStrapi({
        admin: {
          services: {
            mfa: { isEnabled: () => true, unlock, resetUser, clearPasskeys, assertActorReauth },
            user: { findOne },
          },
        },
        sessionManager: () => ({ invalidateRefreshToken: vi.fn(() => Promise.resolve()) }),
      });
      const ctx = createContext(
        {},
        {
          state: { user: { id: 7, roles: options.actorRoles ?? [] } },
          params: { id: '3' },
          notFound: vi.fn(),
          badRequest: vi.fn(),
          internalServerError: vi.fn(),
          request: { query: {}, body: { password: 'pw', code: '123456' } },
        }
      ) as any;
      return { ctx, unlock, resetUser, clearPasskeys, assertActorReauth };
    };

    const actions = [
      ['unlockUser', 'unlock'],
      ['resetUser', 'resetUser'],
      ['deleteUserPasskeys', 'clearPasskeys'],
    ] as const;

    test.each(actions)(
      '%s checks the acting administrator’s own credentials first',
      async (handler, effect) => {
        const doubles = build({ actorRoles: [EDITOR], targetRoles: [EDITOR] });

        await mfaController[handler](doubles.ctx);

        expect(doubles.assertActorReauth).toHaveBeenCalledWith('7', {
          password: 'pw',
          code: '123456',
        });
        expect(doubles.assertActorReauth.mock.invocationCallOrder[0]).toBeLessThan(
          doubles[effect].mock.invocationCallOrder[0]
        );
      }
    );

    test.each(actions)(
      '%s does nothing when the re-authentication fails',
      async (handler, effect) => {
        const doubles = build({ actorRoles: [EDITOR], targetRoles: [EDITOR], reauthFails: true });

        await expect(mfaController[handler](doubles.ctx)).rejects.toThrow('Invalid credentials');
        expect(doubles[effect]).not.toHaveBeenCalled();
      }
    );

    test.each(actions)(
      '%s is 403 for a non-super-admin acting on a super admin',
      async (handler, effect) => {
        const doubles = build({ actorRoles: [EDITOR], targetRoles: [SUPER] });

        await expect(mfaController[handler](doubles.ctx)).rejects.toMatchObject({
          name: 'ForbiddenError',
          details: { code: 'MFA_SUPER_ADMIN_TARGET' },
        });
        // Refused before any credential is checked, so no attempt is spent on it.
        expect(doubles.assertActorReauth).not.toHaveBeenCalled();
        expect(doubles[effect]).not.toHaveBeenCalled();
      }
    );

    test.each(actions)('%s lets a super admin act on a super admin', async (handler, effect) => {
      const doubles = build({ actorRoles: [SUPER], targetRoles: [SUPER] });

      await mfaController[handler](doubles.ctx);

      expect(doubles[effect]).toHaveBeenCalled();
    });
  });

  describe('resetUser', () => {
    const build = (userExists = true, targetId = '3') => {
      const resetUser = vi.fn(() => Promise.resolve());
      const findOne = vi.fn(() =>
        Promise.resolve(userExists ? { id: Number(targetId), roles: [] } : null)
      );
      const assertActorReauth = vi.fn(() => Promise.resolve());
      setStrapi({
        admin: {
          services: {
            mfa: { isEnabled: () => true, resetUser, assertActorReauth },
            user: { findOne },
          },
        },
      });
      const notFound = vi.fn();
      const ctx = createContext(
        {},
        {
          state: { user: { id: 7, roles: [] } },
          params: { id: targetId },
          notFound,
          request: { query: {}, body: {} },
        }
      ) as any;
      return { ctx, resetUser, notFound };
    };

    test('resets and answers 204 with the acting admin recorded', async () => {
      const { ctx, resetUser } = build();
      await mfaController.resetUser(ctx);
      expect(resetUser).toHaveBeenCalledWith('3', { byUserId: '7' });
      expect(ctx.status).toBe(204);
    });

    // Deliberately not a 400, unlike `unlockUser`: the caller's intent is "this account must end
    // up with no second factor", and one that already has none satisfies it.
    test('204 for an account that was never enrolled', async () => {
      const { ctx, resetUser } = build();
      await mfaController.resetUser(ctx);
      expect(resetUser).toHaveBeenCalled();
      expect(ctx.status).toBe(204);
    });

    test('404 when the user does not exist, without touching the factor', async () => {
      const { ctx, resetUser, notFound } = build(false);
      await mfaController.resetUser(ctx);
      expect(notFound).toHaveBeenCalledWith('User does not exist');
      expect(resetUser).not.toHaveBeenCalled();
      expect(ctx.status).not.toBe(204);
    });

    /**
     * Administrator recovery is for other people. Turned on yourself this route is a cheaper
     * `/mfa/disable`: no password, no code, and none of that route's `isMfaRequiredFor` refusal.
     * Under `mode: 'required'` it is an escape hatch that renews itself -- `disable()` leaves
     * `mfaGraceUntil` null, so the next login stamps a fresh grace.
     */
    test("refuses to reset the caller's own factor and points at /mfa/disable", async () => {
      const { ctx, resetUser } = build(true, '7');

      await expect(mfaController.resetUser(ctx)).rejects.toThrow(/two-factor settings/i);
      expect(resetUser).not.toHaveBeenCalled();
      expect(ctx.status).not.toBe(204);
    });
  });

  describe('trusted devices', () => {
    const enabledMfa = (overrides: Record<string, unknown> = {}) => ({
      isEnabled: vi.fn(() => true),
      ...overrides,
    });
    const device = {
      id: '3',
      deviceName: 'Chrome on macOS',
      createdAt: '2026-09-01T00:00:00.000Z',
      expiresAt: '2026-10-01T00:00:00.000Z',
      lastUsedAt: null,
      current: true,
    };

    test('listTrustedDevices passes the presented cookie so the current row can be marked', async () => {
      const listTrustedDevices = vi.fn(() => Promise.resolve([device]));
      setStrapi({ admin: { services: { mfa: enabledMfa({ listTrustedDevices }) } } });
      const { ctx } = buildCtx({}, {}, {}, { cookies: { [MFA_TRUST_COOKIE_NAME]: 'trust-token' } });

      await mfaController.listTrustedDevices(ctx);

      expect(listTrustedDevices).toHaveBeenCalledWith('7', 'trust-token');
      expect(ctx.body).toEqual({ data: [device] });
    });

    test('revokeTrustedDevice: a non-numeric id is a 404 without touching the service', async () => {
      const revokeTrustedDevice = vi.fn();
      setStrapi({ admin: { services: { mfa: enabledMfa({ revokeTrustedDevice }) } } });
      const { ctx, notFound } = buildCtx({}, {}, {}, { params: { id: '3; drop' } });

      await mfaController.revokeTrustedDevice(ctx);

      expect(notFound).toHaveBeenCalled();
      expect(revokeTrustedDevice).not.toHaveBeenCalled();
    });

    test("revokeTrustedDevice: a row that is not the caller's is a 404 and no cookie changes", async () => {
      const revokeTrustedDevice = vi.fn(() => Promise.resolve({ revoked: false, current: false }));
      setStrapi({ admin: { services: { mfa: enabledMfa({ revokeTrustedDevice }) } } });
      const { ctx, notFound, cookiesSet } = buildCtx({}, {}, {}, { params: { id: '3' } });

      await mfaController.revokeTrustedDevice(ctx);

      expect(revokeTrustedDevice).toHaveBeenCalledWith('7', '3', undefined);
      expect(notFound).toHaveBeenCalled();
      expect(cookiesSet).not.toHaveBeenCalled();
    });

    test('revokeTrustedDevice: the current row clears the cookie, another row does not', async () => {
      const revokeTrustedDevice = vi
        .fn()
        .mockResolvedValueOnce({ revoked: true, current: true })
        .mockResolvedValueOnce({ revoked: true, current: false });
      // `revokeTrustedDevice` clears the trust cookie via `clearTrustCookie`, which reads cookie
      // scope options off `strapi.config` (see `session-issuing-paths.vitest.test.ts` for the same
      // double) -- unlike the other trusted-device tests, this is the one where the current row
      // actually triggers that path.
      setStrapi({
        config: { get: vi.fn(() => undefined) },
        admin: { services: { mfa: enabledMfa({ revokeTrustedDevice }) } },
      });

      const current = buildCtx(
        {},
        {},
        {},
        { params: { id: '3' }, cookies: { [MFA_TRUST_COOKIE_NAME]: 'trust-token' } }
      );
      await mfaController.revokeTrustedDevice(current.ctx);
      expect(revokeTrustedDevice).toHaveBeenCalledWith('7', '3', 'trust-token');
      expect(current.ctx.status).toBe(204);
      expect(current.cookiesSet).toHaveBeenCalledWith(
        MFA_TRUST_COOKIE_NAME,
        '',
        expect.objectContaining({ expires: new Date(0) })
      );

      const other = buildCtx(
        {},
        {},
        {},
        { params: { id: '4' }, cookies: { [MFA_TRUST_COOKIE_NAME]: 'trust-token' } }
      );
      await mfaController.revokeTrustedDevice(other.ctx);
      expect(other.ctx.status).toBe(204);
      expect(other.cookiesSet).not.toHaveBeenCalled();
    });

    test('revokeAllTrustedDevices always clears the cookie', async () => {
      const revokeAllTrustedDevices = vi.fn(() => Promise.resolve(2));
      // Same `config` double as above: this handler always calls `clearTrustCookie`.
      setStrapi({
        config: { get: vi.fn(() => undefined) },
        admin: { services: { mfa: enabledMfa({ revokeAllTrustedDevices }) } },
      });
      const { ctx, cookiesSet } = buildCtx();

      await mfaController.revokeAllTrustedDevices(ctx);

      expect(revokeAllTrustedDevices).toHaveBeenCalledWith('7');
      expect(ctx.status).toBe(204);
      expect(cookiesSet).toHaveBeenCalledWith(
        MFA_TRUST_COOKIE_NAME,
        '',
        expect.objectContaining({ expires: new Date(0) })
      );
    });

    test('listUserTrustedDevices: 404 for an unknown user; current is stripped for a known one', async () => {
      const listTrustedDevices = vi.fn(() => Promise.resolve([device]));
      const findOne = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 42 });
      setStrapi({
        admin: { services: { mfa: enabledMfa({ listTrustedDevices }), user: { findOne } } },
      });

      const unknown = buildCtx({}, {}, {}, { params: { id: '42' } });
      await mfaController.listUserTrustedDevices(unknown.ctx);
      expect(unknown.notFound).toHaveBeenCalled();
      expect(listTrustedDevices).not.toHaveBeenCalled();

      const known = buildCtx(
        {},
        {},
        {},
        { params: { id: '42' }, cookies: { [MFA_TRUST_COOKIE_NAME]: 'trust-token' } }
      );
      await mfaController.listUserTrustedDevices(known.ctx);
      expect(listTrustedDevices).toHaveBeenCalledWith('42');
      expect(known.ctx.body).toEqual({
        data: [
          {
            id: '3',
            deviceName: 'Chrome on macOS',
            createdAt: '2026-09-01T00:00:00.000Z',
            expiresAt: '2026-10-01T00:00:00.000Z',
            lastUsedAt: null,
          },
        ],
      });
    });

    test('revokeUserTrustedDevices: 404 for an unknown user; names the acting administrator otherwise', async () => {
      const revokeAllTrustedDevices = vi.fn(() => Promise.resolve(1));
      const findOne = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 42 });
      setStrapi({
        admin: { services: { mfa: enabledMfa({ revokeAllTrustedDevices }), user: { findOne } } },
      });

      const unknown = buildCtx({}, {}, {}, { params: { id: '42' } });
      await mfaController.revokeUserTrustedDevices(unknown.ctx);
      expect(unknown.notFound).toHaveBeenCalled();
      expect(revokeAllTrustedDevices).not.toHaveBeenCalled();

      const known = buildCtx({}, {}, {}, { params: { id: '42' } });
      await mfaController.revokeUserTrustedDevices(known.ctx);
      expect(revokeAllTrustedDevices).toHaveBeenCalledWith('42', { byUserId: '7' });
      expect(known.ctx.status).toBe(204);
    });
  });

  describe('passkeys', () => {
    const buildStrapiWithPasskeys = (overrides: Record<string, unknown> = {}) => {
      const passkeySettings = vi.fn(() => Promise.resolve({ enabled: true }));
      const hasActiveTotp = vi.fn(() => Promise.resolve(true));
      const isEnrolled = vi.fn(() => Promise.resolve(true));
      const assertPasswordAndFactor = vi.fn(() => Promise.resolve());
      const passkeyRegistrationOptions = vi.fn(() =>
        Promise.resolve({
          challenge: 'opts-challenge',
          rp: { id: 'cms.example.com', name: 'Strapi' },
        })
      );
      const registerPasskey = vi.fn(() =>
        Promise.resolve({ id: '4', name: 'Work laptop', createdAt: 'now', lastUsedAt: null })
      );
      const listPasskeys = vi.fn(() => Promise.resolve([]));
      const countStoredPasskeys = vi.fn(() => Promise.resolve(2));
      const deletePasskey = vi.fn(() => Promise.resolve({ deleted: true, lastFactor: false }));
      const isPasskeyLastFactor = vi.fn(() => Promise.resolve(false));
      const isMfaRequiredFor = vi.fn(() => Promise.resolve(false));
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      const clearPasskeys = vi.fn(() => Promise.resolve({ count: 2, lastFactor: false }));
      const recordEvent = vi.fn(() => Promise.resolve());
      const notify = vi.fn(() => Promise.resolve());
      const findOne = vi.fn((id: string) =>
        Promise.resolve(id === '404' ? null : { id: Number(id), roles: [] })
      );

      const mfa = {
        isEnabled: () => true,
        passkeySettings,
        hasActiveTotp,
        isEnrolled,
        assertPasswordAndFactor,
        passkeyRegistrationOptions,
        registerPasskey,
        listPasskeys,
        countStoredPasskeys,
        deletePasskey,
        isPasskeyLastFactor,
        isMfaRequiredFor,
        clearPasskeys,
        recordEvent,
        notify,
        assertActorReauth: vi.fn(() => Promise.resolve()),
        ...overrides,
      };

      setStrapi({
        admin: { services: { mfa, user: { findOne } } },
        sessionManager: () => ({
          listSessions: vi.fn(() => Promise.resolve([])),
          invalidateRefreshToken,
        }),
      });

      // Read back off `mfa` itself, not the local consts above: an override in `overrides`
      // replaces the property on `mfa` (what the controller actually calls) without touching the
      // shadowed local binding, so a caller asserting on the returned handle for an overridden
      // key must see the same function the controller reached through `getService('mfa')`.
      return {
        passkeySettings: mfa.passkeySettings,
        hasActiveTotp: mfa.hasActiveTotp,
        assertPasswordAndFactor: mfa.assertPasswordAndFactor,
        passkeyRegistrationOptions: mfa.passkeyRegistrationOptions,
        registerPasskey: mfa.registerPasskey,
        listPasskeys: mfa.listPasskeys,
        countStoredPasskeys: mfa.countStoredPasskeys,
        deletePasskey: mfa.deletePasskey,
        clearPasskeys: mfa.clearPasskeys,
        recordEvent: mfa.recordEvent,
        notify: mfa.notify,
        assertActorReauth: mfa.assertActorReauth,
        invalidateRefreshToken,
        findOne,
      };
    };

    test('options refuses with "Passkeys are disabled" before the body is even validated', async () => {
      const doubles = buildStrapiWithPasskeys({
        passkeySettings: vi.fn(() => Promise.resolve({ enabled: false })),
      });
      // An empty body would fail validation too; the policy message is what must come back, and
      // no attempt may be spent on a request that can never succeed.
      const { ctx } = buildCtx({});

      await expect(mfaController.passkeyRegistrationOptions(ctx)).rejects.toThrow(
        'Passkeys are disabled'
      );
      expect(doubles.assertPasswordAndFactor).not.toHaveBeenCalled();
      expect(doubles.passkeyRegistrationOptions).not.toHaveBeenCalled();
    });

    test('options refuses a caller with no factor: a passkey is never the first one', async () => {
      const doubles = buildStrapiWithPasskeys({
        isEnrolled: vi.fn(() => Promise.resolve(false)),
      });
      const { ctx } = buildCtx({ password: 'pw', code: '123456' });

      await expect(mfaController.passkeyRegistrationOptions(ctx)).rejects.toThrow(
        'Set up two-factor authentication before adding a passkey.'
      );
      expect(doubles.assertPasswordAndFactor).not.toHaveBeenCalled();
    });

    test('options accepts an account whose only factor is a passkey', async () => {
      const doubles = buildStrapiWithPasskeys({
        hasActiveTotp: vi.fn(() => Promise.resolve(false)),
      });
      const { ctx } = buildCtx({ password: 'pw', code: 'ABCDE-FGHJK' });

      await mfaController.passkeyRegistrationOptions(ctx);

      expect(doubles.passkeyRegistrationOptions).toHaveBeenCalledWith('7');
    });

    test('options costs a password and a live factor, then returns the options object', async () => {
      const doubles = buildStrapiWithPasskeys();
      const { ctx } = buildCtx({ password: 'pw', code: ' 123456 ' });

      await mfaController.passkeyRegistrationOptions(ctx);

      expect(doubles.assertPasswordAndFactor).toHaveBeenCalledWith('7', 'pw', '123456');
      expect(ctx.body.data).toMatchObject({ challenge: 'opts-challenge' });
    });

    // The single most important property of this handler -- a password alone must never
    // authorise a brand-new second factor. The gate is `validatePasskeyOptionsInput` requiring
    // `code` plus `assertPasswordAndFactor` verifying it; both halves are pinned so neither can be
    // silently loosened (e.g. `code` becoming optional in the schema) without a red test here.
    test('a password alone does not authorise a new factor', async () => {
      const doubles = buildStrapiWithPasskeys();
      const { ctx } = buildCtx({ password: 'pw' }); // no code

      await expect(mfaController.passkeyRegistrationOptions(ctx)).rejects.toMatchObject({
        name: 'ValidationError',
      });
      expect(doubles.assertPasswordAndFactor).not.toHaveBeenCalled();
      expect(doubles.passkeyRegistrationOptions).not.toHaveBeenCalled();
    });

    test('a wrong code refuses even with the right password, and issues no ceremony', async () => {
      const doubles = buildStrapiWithPasskeys({
        assertPasswordAndFactor: vi.fn(() =>
          Promise.reject(new errors.ValidationError('Invalid code'))
        ),
      });
      const { ctx } = buildCtx({ password: 'pw', code: '000000' });

      await expect(mfaController.passkeyRegistrationOptions(ctx)).rejects.toThrow('Invalid code');
      expect(doubles.passkeyRegistrationOptions).not.toHaveBeenCalled();
      expect(ctx.body).toBeUndefined();
    });

    test('register trims the name and returns only the four public fields', async () => {
      const doubles = buildStrapiWithPasskeys();
      const registration = { id: 'cred-1', response: {} };
      const { ctx } = buildCtx({ name: '  Work laptop  ', registration });

      await mfaController.registerPasskey(ctx);

      expect(doubles.registerPasskey).toHaveBeenCalledWith('7', 'Work laptop', registration);
      expect(ctx.body).toEqual({
        data: { id: '4', name: 'Work laptop', createdAt: 'now', lastUsedAt: null },
      });
    });

    test.each([[''], ['   '], ['x'.repeat(51)]])('register rejects the name %p', async (name) => {
      // A bare `rejects.toThrow()` would pass on any rejection at all, including one caused by a
      // missing mock, so the doubles are kept and asserted: the refusal must happen *before* the
      // service is reached.
      const doubles = buildStrapiWithPasskeys();
      const { ctx } = buildCtx({ name, registration: { id: 'cred-1' } });

      await expect(mfaController.registerPasskey(ctx)).rejects.toMatchObject({
        name: 'ValidationError',
      });
      expect(doubles.registerPasskey).not.toHaveBeenCalled();
    });

    test("the list is the caller's own", async () => {
      const doubles = buildStrapiWithPasskeys();
      const { ctx } = buildCtx();

      await mfaController.listPasskeys(ctx);

      expect(doubles.listPasskeys).toHaveBeenCalledWith('7');
      expect(ctx.body).toEqual({ data: [] });
    });

    /** Removing a credential costs what registering one does, and names its id in the body. */
    const CREDENTIALS = { password: 'pw', code: '123456' };
    const removalBody = (id: string) => ({ id, ...CREDENTIALS });

    test('delete: a non-numeric id is refused without touching the service', async () => {
      const doubles = buildStrapiWithPasskeys();
      const { ctx } = buildCtx(removalBody('abc'));

      // The schema carries the digits-only guard now that the id arrives in the body, so this is
      // a validation refusal rather than the handler's own 404. Either way: nothing is touched.
      await expect(mfaController.deletePasskey(ctx)).rejects.toMatchObject({
        name: 'ValidationError',
      });

      expect(doubles.assertPasswordAndFactor).not.toHaveBeenCalled();
      expect(doubles.deletePasskey).not.toHaveBeenCalled();
    });

    test("delete: a row that is not the caller's is a 404; their own is a 204 with no body", async () => {
      const missing = buildStrapiWithPasskeys({
        deletePasskey: vi.fn(() => Promise.resolve({ deleted: false, lastFactor: false })),
      });
      const first = buildCtx(removalBody('9'));
      await mfaController.deletePasskey(first.ctx);
      expect(first.notFound).toHaveBeenCalled();
      expect(missing.deletePasskey).toHaveBeenCalledWith('7', '9', { required: false });

      // A body that tries to supply its own owner is refused outright by the credential schema,
      // which allows no unspecified keys -- and the handler would ignore it anyway, since it
      // reads the owner from the session. Either way the row is never touched.
      const spoofed = buildStrapiWithPasskeys({
        deletePasskey: vi.fn(() => Promise.resolve({ deleted: false, lastFactor: false })),
      });
      const injected = buildCtx({ ...removalBody('9'), userId: '8' });
      await expect(mfaController.deletePasskey(injected.ctx)).rejects.toThrow(/userId/);
      expect(spoofed.deletePasskey).not.toHaveBeenCalled();

      const allowed = buildStrapiWithPasskeys();
      const second = buildCtx(removalBody('9'));
      await mfaController.deletePasskey(second.ctx);
      expect(second.ctx.status).toBe(204);
      expect(second.ctx.body).toBeUndefined();
      expect(allowed.assertPasswordAndFactor).toHaveBeenCalledWith('7', 'pw', '123456');
    });

    /**
     * Registering a credential costs a password and a live code. Removing one has to cost the
     * same, or a session alone can strip the holder's hardware keys one request at a time.
     */
    test('delete: a wrong credential is refused before the row is touched', async () => {
      const refused = buildStrapiWithPasskeys({
        assertPasswordAndFactor: vi.fn(() => Promise.reject(new Error('Invalid credentials'))),
      });
      const { ctx } = buildCtx(removalBody('9'));

      await expect(mfaController.deletePasskey(ctx)).rejects.toThrow(/invalid credentials/i);

      expect(refused.deletePasskey).not.toHaveBeenCalled();
    });

    test('delete: a body with no credentials never reaches the service', async () => {
      const doubles = buildStrapiWithPasskeys();
      const { ctx } = buildCtx({ id: '9' });

      await expect(mfaController.deletePasskey(ctx)).rejects.toMatchObject({
        name: 'ValidationError',
      });

      expect(doubles.assertPasswordAndFactor).not.toHaveBeenCalled();
      expect(doubles.deletePasskey).not.toHaveBeenCalled();
    });

    test('delete: removing the last factor of a required account is refused before anything is spent', async () => {
      const doubles = buildStrapiWithPasskeys({
        isPasskeyLastFactor: vi.fn(() => Promise.resolve(true)),
        isMfaRequiredFor: vi.fn(() => Promise.resolve(true)),
      });
      (globalThis as any).strapi.sessionManager = () => ({});
      const { ctx } = buildCtx(removalBody('9'));

      await expect(mfaController.deletePasskey(ctx)).rejects.toMatchObject({
        details: { code: 'MFA_REQUIRED' },
      });
      expect(doubles.assertPasswordAndFactor).not.toHaveBeenCalled();
      expect(doubles.deletePasskey).not.toHaveBeenCalled();
    });

    test('delete: removing the last factor is a disable, other devices signed out', async () => {
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      const doubles = buildStrapiWithPasskeys({
        isPasskeyLastFactor: vi.fn(() => Promise.resolve(true)),
        isMfaRequiredFor: vi.fn(() => Promise.resolve(false)),
        deletePasskey: vi.fn(() => Promise.resolve({ deleted: true, lastFactor: true })),
      });
      (globalThis as any).strapi.sessionManager = () => ({
        listSessions: vi.fn(() => Promise.resolve([])),
        invalidateRefreshToken,
      });
      const { ctx } = buildCtx(removalBody('9'));

      await mfaController.deletePasskey(ctx);

      expect(ctx.status).toBe(204);
      expect(invalidateRefreshToken).toHaveBeenCalledWith('7');
      expect(doubles.recordEvent).toHaveBeenCalledWith('7', 'disabled', expect.anything());
      expect(doubles.notify).toHaveBeenCalledWith('7', 'disabled');
    });

    test('the administrator count: 404 for an unknown user, a bare number for a known one', async () => {
      const doubles = buildStrapiWithPasskeys();

      const unknown = buildCtx({}, {}, {}, { params: { id: '404' } });
      await mfaController.listUserPasskeys(unknown.ctx);
      expect(unknown.notFound).toHaveBeenCalled();
      expect(doubles.countStoredPasskeys).not.toHaveBeenCalled();

      const known = buildCtx({}, {}, {}, { params: { id: '12' } });
      await mfaController.listUserPasskeys(known.ctx);
      // A number, not an inventory of somebody's hardware.
      expect(known.ctx.body).toEqual({ data: { count: 2 } });
    });

    test('the administrator delete names the acting administrator and how many it covered', async () => {
      const doubles = buildStrapiWithPasskeys();
      const { ctx } = buildCtx({}, {}, {}, { params: { id: '12' } });

      await mfaController.deleteUserPasskeys(ctx);

      expect(doubles.clearPasskeys).toHaveBeenCalledWith('12');
      expect(doubles.recordEvent).toHaveBeenCalledWith('12', 'passkey_removed', {
        byUserId: '7',
        count: 2,
      });
      expect(doubles.notify).toHaveBeenCalledWith('12', 'passkey_removed', {
        byUserId: '7',
        count: 2,
      });
      expect(ctx.status).toBe(204);
      expect(ctx.body).toBeUndefined();
    });

    test('the administrator delete on an empty list leaves no notice behind', async () => {
      const doubles = buildStrapiWithPasskeys({
        clearPasskeys: vi.fn(() => Promise.resolve({ count: 0, lastFactor: false })),
      });
      const { ctx } = buildCtx({}, {}, {}, { params: { id: '12' } });

      await mfaController.deleteUserPasskeys(ctx);

      expect(doubles.recordEvent).not.toHaveBeenCalled();
      expect(doubles.notify).not.toHaveBeenCalled();
      expect(ctx.status).toBe(204);
    });

    test('the administrator delete refuses the acting administrator as its target', async () => {
      const doubles = buildStrapiWithPasskeys();
      const { ctx } = buildCtx({}, {}, {}, { params: { id: '7' } });

      await expect(mfaController.deleteUserPasskeys(ctx)).rejects.toThrow(
        /your profile to remove your own passkeys/
      );
      expect(doubles.assertActorReauth).not.toHaveBeenCalled();
      expect(doubles.clearPasskeys).not.toHaveBeenCalled();
    });

    test("removing a user's last factor ends as a reset does: signed out, disabled recorded", async () => {
      const doubles = buildStrapiWithPasskeys({
        clearPasskeys: vi.fn(() => Promise.resolve({ count: 1, lastFactor: true })),
      });
      const { ctx } = buildCtx({}, {}, {}, { params: { id: '12' } });

      await mfaController.deleteUserPasskeys(ctx);

      expect(doubles.invalidateRefreshToken).toHaveBeenCalledWith('12');
      expect(doubles.recordEvent).toHaveBeenCalledWith('12', 'disabled', { byUserId: '7' });
      expect(doubles.notify).toHaveBeenCalledWith('12', 'disabled', { byUserId: '7' });
      expect(doubles.recordEvent).toHaveBeenCalledWith('12', 'passkey_removed', {
        byUserId: '7',
        count: 1,
      });
    });

    test('the administrator delete refuses, removing nothing, where sessions cannot be signed out', async () => {
      const doubles = buildStrapiWithPasskeys();
      (globalThis as any).strapi.sessionManager = undefined;
      const { ctx, internalServerError } = buildCtx({}, {}, {}, { params: { id: '12' } });

      await mfaController.deleteUserPasskeys(ctx);

      expect(internalServerError).toHaveBeenCalled();
      expect(doubles.clearPasskeys).not.toHaveBeenCalled();
    });

    test('the administrator delete is a 404 for an unknown user, and deletes nothing', async () => {
      const doubles = buildStrapiWithPasskeys();
      const { ctx, notFound } = buildCtx({}, {}, {}, { params: { id: '404' } });

      await mfaController.deleteUserPasskeys(ctx);

      expect(notFound).toHaveBeenCalled();
      expect(doubles.clearPasskeys).not.toHaveBeenCalled();
    });
  });
});
