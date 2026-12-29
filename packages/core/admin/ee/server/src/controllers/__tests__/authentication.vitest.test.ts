import { describe, test, expect, afterEach, vi } from 'vitest';
import { emitAudit, errors } from '@strapi/utils';

import authenticationController from '../authentication';

vi.mock('@strapi/utils', async () => ({
  ...(await vi.importActual<typeof import('@strapi/utils')>('@strapi/utils')),
  emitAudit: vi.fn(),
}));

describe('EE authentication controller', () => {
  describe('updateProviderLoginOptions', () => {
    const storedProviders = { autoRegister: false, defaultRole: null, ssoLockedRoles: [1] };

    const setup = ({
      mfaEnabled = false,
      stepUp = true,
    }: {
      /** Two-factor authentication on: the future flag and the kill switch. */
      mfaEnabled?: boolean;
      /** Whether the request carries a usable step-up token. */
      stepUp?: boolean;
    } = {}) => {
      const adminStore = {
        get: vi.fn(async () => ({ providers: storedProviders, other: 'kept' })),
        set: vi.fn(),
      };
      const consumeStepUp = vi.fn(() =>
        stepUp
          ? Promise.resolve()
          : Promise.reject(
              new errors.ValidationError('This action needs a step-up re-authentication', {
                code: 'MFA_REAUTH_REQUIRED',
              })
            )
      );

      global.strapi = {
        store: vi.fn(async () => adminStore),
        admin: {
          services: {
            role: { exists: vi.fn(async () => true) },
            mfa: { isEnabled: () => mfaEnabled, consumeStepUp },
          },
        },
        telemetry: { send: vi.fn() },
      } as any;

      return Object.assign(adminStore, { consumeStepUp });
    };

    const tokenState = { auth: { strategy: { name: 'admin-token' }, credentials: { id: 5 } } };

    afterEach(() => {
      vi.clearAllMocks();
    });

    test('stores the options and emits sso-settings.update with the changes', async () => {
      const adminStore = setup();
      const body = { autoRegister: true, defaultRole: 3, ssoLockedRoles: [1] };
      const ctx = { request: { body } } as any;

      await authenticationController.updateProviderLoginOptions(ctx);

      expect(adminStore.set).toHaveBeenCalledWith({
        key: 'auth',
        value: { providers: body, other: 'kept' },
      });
      expect(emitAudit).toHaveBeenCalledWith({ strapi }, 'sso-settings.update', {
        changes: {
          autoRegister: { before: false, after: true },
          defaultRole: { before: null, after: 3 },
        },
      });
      expect(ctx.body).toEqual({ data: body });
    });

    test('emits nothing when no option changed', async () => {
      const adminStore = setup();
      const ctx = { request: { body: { ...storedProviders } } } as any;

      await authenticationController.updateProviderLoginOptions(ctx);

      expect(adminStore.set).toHaveBeenCalled();
      expect(emitAudit).not.toHaveBeenCalled();
    });

    test('asks for no step-up and accepts an admin API token with two-factor authentication off', async () => {
      const adminStore = setup();
      const ctx = { request: { body: { ...storedProviders } }, state: tokenState } as any;

      await authenticationController.updateProviderLoginOptions(ctx);

      expect(adminStore.consumeStepUp).not.toHaveBeenCalled();
      expect(adminStore.set).toHaveBeenCalled();
    });

    describe('with two-factor authentication on', () => {
      const body = { autoRegister: false, defaultRole: null, ssoLockedRoles: [1, 2] };

      test('refuses an admin API token before reading anything', async () => {
        const adminStore = setup({ mfaEnabled: true });
        const ctx = { request: { body }, state: tokenState } as any;

        await expect(
          authenticationController.updateProviderLoginOptions(ctx)
        ).rejects.toBeInstanceOf(errors.PolicyError);
        expect(adminStore.consumeStepUp).not.toHaveBeenCalled();
        expect(adminStore.set).not.toHaveBeenCalled();
      });

      test('is refused without a step-up', async () => {
        const adminStore = setup({ mfaEnabled: true, stepUp: false });
        const ctx = { request: { body }, state: {} } as any;

        await expect(
          authenticationController.updateProviderLoginOptions(ctx)
        ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_REQUIRED' } });
        expect(adminStore.consumeStepUp).toHaveBeenCalledWith(ctx, 'sso.providers.options.update');
        expect(adminStore.set).not.toHaveBeenCalled();
      });

      test('does not spend the step-up on an invalid body', async () => {
        const adminStore = setup({ mfaEnabled: true });
        const ctx = { request: { body: { autoRegister: 'maybe' } }, state: {} } as any;

        await expect(authenticationController.updateProviderLoginOptions(ctx)).rejects.toThrow();
        expect(adminStore.consumeStepUp).not.toHaveBeenCalled();
        expect(adminStore.set).not.toHaveBeenCalled();
      });

      test('stores the options with a step-up', async () => {
        const adminStore = setup({ mfaEnabled: true });
        const ctx = { request: { body }, state: {} } as any;

        await authenticationController.updateProviderLoginOptions(ctx);

        expect(adminStore.consumeStepUp).toHaveBeenCalledTimes(1);
        expect(adminStore.set).toHaveBeenCalledWith({
          key: 'auth',
          value: { providers: body, other: 'kept' },
        });
      });
    });
  });
});
