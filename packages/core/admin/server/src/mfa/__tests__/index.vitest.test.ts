import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import { persistTablesWithPrefix } from '../../../../ee/server/src/services/persist-tables';
import mfaFeature from '..';
import { MFA_MODELS } from '../models';

vi.mock('../../../../ee/server/src/services/persist-tables', () => ({
  persistTablesWithPrefix: vi.fn(() => Promise.resolve()),
}));

const setup = ({ flagOn, killSwitchOn = true }: { flagOn: boolean; killSwitchOn?: boolean }) => {
  const policiesAdd = vi.fn();
  const middlewaresAdd = vi.fn();
  const modelsAdd = vi.fn();
  const subscribe = vi.fn();
  const registerMany = vi.fn(() => Promise.resolve());
  const mfa = {
    isEnabled: vi.fn(() => flagOn && killSwitchOn),
    bootstrap: vi.fn(() => Promise.resolve()),
  };
  const registries: Record<string, { add: typeof policiesAdd }> = {
    policies: { add: policiesAdd },
    middlewares: { add: middlewaresAdd },
    models: { add: modelsAdd },
  };

  const strapi = {
    config: { get: vi.fn(() => undefined) },
    log: { warn: vi.fn() },
    features: {
      future: { isEnabled: vi.fn((name: string) => name === 'unstableAdminMfa' && flagOn) },
    },
    get: vi.fn((name: string) => registries[name]),
    service: vi.fn((uid: string) => {
      if (uid === 'admin::mfa') return mfa;
      if (uid === 'admin::permission') return { actionProvider: { registerMany } };
      throw new Error(`Unexpected service ${uid}`);
    }),
    db: {
      lifecycles: { subscribe },
      query: vi.fn(() => {
        throw new Error('no query expected');
      }),
    },
  };
  global.strapi = strapi as any;

  return {
    strapi: strapi as any,
    policiesAdd,
    middlewaresAdd,
    modelsAdd,
    subscribe,
    registerMany,
    mfa,
  };
};

describe('admin two-factor feature registration', () => {
  beforeEach(() => {
    vi.mocked(persistTablesWithPrefix).mockClear();
  });

  afterEach(() => {
    // @ts-expect-error - test cleanup
    delete global.strapi;
  });

  describe('with the future flag off', () => {
    test('register adds no model, no policy and no middleware', () => {
      const { strapi, policiesAdd, middlewaresAdd, modelsAdd } = setup({ flagOn: false });

      mfaFeature.register({ strapi });

      expect(modelsAdd).not.toHaveBeenCalled();
      expect(policiesAdd).not.toHaveBeenCalled();
      expect(middlewaresAdd).not.toHaveBeenCalled();
    });

    test('bootstrap registers nothing and only runs the service bootstrap', async () => {
      // The service bootstrap then records a switch-off, if any, and returns (see syncFeatureState)
      const { strapi, subscribe, registerMany, mfa } = setup({ flagOn: false });

      await mfaFeature.bootstrap({ strapi });

      expect(persistTablesWithPrefix).not.toHaveBeenCalled();
      expect(registerMany).not.toHaveBeenCalled();
      expect(subscribe).not.toHaveBeenCalled();
      expect(mfa.bootstrap).toHaveBeenCalledTimes(1);
      expect(strapi.db.query).not.toHaveBeenCalled();
    });
  });

  describe('with the future flag on', () => {
    test('register adds the models, the admin::isMfaEnabled and admin::isSessionAuthenticated policies and the admin::mfa-rate-limit middleware', () => {
      const { strapi, policiesAdd, middlewaresAdd, modelsAdd } = setup({ flagOn: true });

      mfaFeature.register({ strapi });

      expect(modelsAdd).toHaveBeenCalledTimes(MFA_MODELS.length);
      for (const model of MFA_MODELS) {
        expect(modelsAdd).toHaveBeenCalledWith(model);
      }

      expect(policiesAdd).toHaveBeenCalledWith('admin::', {
        isMfaEnabled: expect.objectContaining({ name: 'admin::isMfaEnabled' }),
        isSessionAuthenticated: expect.objectContaining({ name: 'admin::isSessionAuthenticated' }),
      });
      expect(middlewaresAdd).toHaveBeenCalledWith('admin::', {
        'mfa-rate-limit': expect.any(Function),
      });
    });

    test('bootstrap persists the tables, registers the actions and hooks, then boots the service', async () => {
      const { strapi, subscribe, registerMany, mfa } = setup({ flagOn: true });

      await mfaFeature.bootstrap({ strapi });

      expect(persistTablesWithPrefix).toHaveBeenCalledWith('strapi_admin_mfa');
      expect(registerMany).toHaveBeenCalledWith([
        expect.objectContaining({ uid: 'security-settings.read' }),
        expect.objectContaining({ uid: 'security-settings.update' }),
      ]);
      expect(subscribe).toHaveBeenCalledWith(expect.objectContaining({ models: ['admin::user'] }));
      expect(mfa.bootstrap).toHaveBeenCalledTimes(1);
    });

    test('with the kill switch off the actions stay unregistered, everything else is in place', async () => {
      // Their role grants are kept meanwhile (`services/permission/dormant-actions.ts`)
      const { strapi, subscribe, registerMany, mfa } = setup({ flagOn: true, killSwitchOn: false });

      await mfaFeature.bootstrap({ strapi });

      expect(registerMany).not.toHaveBeenCalled();
      expect(persistTablesWithPrefix).toHaveBeenCalledWith('strapi_admin_mfa');
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(mfa.bootstrap).toHaveBeenCalledTimes(1);
    });
  });
});
