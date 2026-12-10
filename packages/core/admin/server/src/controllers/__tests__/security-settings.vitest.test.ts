import { describe, test, expect, vi } from 'vitest';
import createContext from 'unit-test-utils/create-context';
import controller from '../security-settings';

const setStrapi = (value: object) => {
  (globalThis as any).strapi = value;
};

const buildCtx = (body: Record<string, unknown> = {}) => {
  const notFound = vi.fn();
  const ctx = createContext(
    { body },
    { state: { user: { id: 7 } }, notFound, request: { query: {}, body } }
  ) as any;
  return { ctx, notFound };
};

const settings = {
  mfa: { mode: 'optional', graceDays: 7, requiredRoles: [] },
  trustedDevices: { enabled: true, days: 30 },
  passkeys: { enabled: true },
};

describe('security-settings controller', () => {
  test('get returns the settings and the roles exempt from two-factor authentication', async () => {
    setStrapi({
      admin: {
        services: {
          mfa: { isEnabled: () => true, exemptRoleIds: vi.fn(async () => ['9']) },
          'security-settings': { getSettings: vi.fn(() => Promise.resolve(settings)) },
        },
      },
    });
    const { ctx } = buildCtx();

    await controller.get(ctx);

    expect(ctx.body).toEqual({ data: { ...settings, mfaExemptRoles: ['9'] } });
  });

  test('passkeysImpact returns the stored passkeys and the accounts left with no usable factor', async () => {
    setStrapi({
      admin: {
        services: {
          mfa: {
            isEnabled: () => true,
            countAllPasskeys: vi.fn(async () => 4),
            countPasskeyOnlyUsers: vi.fn(async () => 1),
          },
        },
      },
    });
    const { ctx } = buildCtx();

    await controller.passkeysImpact(ctx);

    expect(ctx.body).toEqual({ data: { count: 4, passkeyOnlyUsers: 1 } });
  });

  test('update validates the body and forwards it with the acting user', async () => {
    const updateSettings = vi.fn(() => Promise.resolve(settings));
    setStrapi({
      admin: {
        services: { mfa: { isEnabled: () => true }, 'security-settings': { updateSettings } },
      },
    });
    const body = {
      mfa: { mode: 'required', graceDays: 3, requiredRoles: ['2'] },
      password: 'pw',
      code: ' 123456 ',
    };
    const { ctx } = buildCtx(body);

    await controller.update(ctx);

    expect(updateSettings).toHaveBeenCalledWith({ ...body, code: '123456' }, { id: 7 });
    expect(ctx.body).toEqual({ data: settings });
  });

  test('update accepts a body with only trustedDevices', async () => {
    const updateSettings = vi.fn(() => Promise.resolve(settings));
    setStrapi({
      admin: {
        services: { mfa: { isEnabled: () => true }, 'security-settings': { updateSettings } },
      },
    });
    const body = { trustedDevices: { enabled: false, days: 7 } };
    const { ctx } = buildCtx(body);

    await controller.update(ctx);

    expect(updateSettings).toHaveBeenCalledWith({ ...body, code: undefined }, { id: 7 });
  });

  test('update accepts a body with only mfa', async () => {
    const updateSettings = vi.fn(() => Promise.resolve(settings));
    setStrapi({
      admin: {
        services: { mfa: { isEnabled: () => true }, 'security-settings': { updateSettings } },
      },
    });
    const body = { mfa: { mode: 'optional', graceDays: 7, requiredRoles: [] } };
    const { ctx } = buildCtx(body);

    await controller.update(ctx);

    expect(updateSettings).toHaveBeenCalledWith({ ...body, code: undefined }, { id: 7 });
  });

  test.each([
    [{ mfa: { mode: 'sometimes', graceDays: 7, requiredRoles: [] } }],
    [{ mfa: { mode: 'optional', graceDays: 0, requiredRoles: [] } }],
    [{ mfa: { mode: 'optional', graceDays: 31, requiredRoles: [] } }],
    [{ mfa: { mode: 'optional', graceDays: 7.5, requiredRoles: [] } }],
    [{ mfa: { mode: 'optional', graceDays: 7 } }],
    [{ mfa: { mode: 'optional', graceDays: 7, requiredRoles: [], extra: true } }],
    [{}],
    [{ password: 'pw' }],
    [{ trustedDevices: { enabled: true, days: 0 } }],
    [{ trustedDevices: { enabled: true, days: 91 } }],
    [{ trustedDevices: { enabled: true, days: 7.5 } }],
    [{ trustedDevices: { enabled: 'yes', days: 30 } }],
    [{ trustedDevices: { enabled: true } }],
    [{ trustedDevices: { enabled: true, days: 30, extra: true } }],
  ])('update rejects an invalid body %j', async (body) => {
    const updateSettings = vi.fn();
    setStrapi({
      admin: {
        services: { mfa: { isEnabled: () => true }, 'security-settings': { updateSettings } },
      },
    });
    const { ctx } = buildCtx(body);

    await expect(controller.update(ctx)).rejects.toMatchObject({ name: 'ValidationError' });
    expect(updateSettings).not.toHaveBeenCalled();
  });
});
