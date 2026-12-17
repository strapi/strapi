import { describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { deleteRecords, restoreConfigs } from '../strategies/restore';
import { getProtectedCoreStoreKeys, isProtectedCoreStoreKey } from '../../../transfer-policy';
import type { IConfiguration } from '../../../../types';

vi.mock('../../../utils/project-settings-logos', () => ({
  restoreProjectSettingsRow: vi.fn(async (_strapi: unknown, row: unknown) => row),
}));

const MFA_KEYS = ['core_admin_security-settings', 'core_admin_mfa-feature-state'];

const createStrapi = ({ mfaFlag }: { mfaFlag: boolean }) => {
  const create = vi.fn(async ({ data }: { data: unknown }) => data);
  const deleteMany = vi.fn(async () => ({ count: 0 }));
  const query = vi.fn(() => ({ create, deleteMany }));

  const strapi = {
    contentTypes: {},
    features: {
      future: { isEnabled: vi.fn((name: string) => mfaFlag && name === 'unstableAdminMfa') },
    },
    get: vi.fn(() => ({ get: () => [] })),
    db: { query },
  } as unknown as Core.Strapi;

  return { strapi, query, create, deleteMany };
};

const coreStoreRow = (key: string): IConfiguration =>
  ({
    type: 'core-store',
    value: { id: 7, key, value: { pushed: true }, type: 'object' },
  }) as unknown as IConfiguration;

describe('admin security settings in core_store during a transfer', () => {
  describe('getProtectedCoreStoreKeys', () => {
    it('lists the two-factor policy rows with the flag off', () => {
      const { strapi } = createStrapi({ mfaFlag: false });

      expect(getProtectedCoreStoreKeys(strapi)).toEqual(MFA_KEYS);
    });

    it('adds the admin auth settings with the flag on', () => {
      const { strapi } = createStrapi({ mfaFlag: true });

      expect(getProtectedCoreStoreKeys(strapi)).toEqual([...MFA_KEYS, 'core_admin_auth']);
    });

    it('treats a Strapi without the features service as flag off', () => {
      expect(getProtectedCoreStoreKeys({} as Core.Strapi)).toEqual(MFA_KEYS);
    });
  });

  describe('isProtectedCoreStoreKey', () => {
    it('ignores what is not a string', () => {
      const { strapi } = createStrapi({ mfaFlag: true });

      expect(isProtectedCoreStoreKey(strapi, undefined)).toBe(false);
      expect(isProtectedCoreStoreKey(strapi, 42)).toBe(false);
    });
  });

  describe('writing configuration', () => {
    it.each(MFA_KEYS)('skips %s whatever the flag', async (key) => {
      for (const mfaFlag of [false, true]) {
        const { strapi, create } = createStrapi({ mfaFlag });

        await restoreConfigs(strapi, coreStoreRow(key));

        expect(create).not.toHaveBeenCalled();
      }
    });

    it.each([
      'CORE_ADMIN_SECURITY-SETTINGS',
      'Core_Admin_Security-Settings',
      'core_admin_security-settings ',
      ' core_admin_security-settings',
      'core_admin_mfa-feature-state  ',
      'CORE_ADMIN_AUTH',
      'core_admin_auth ',
    ])('skips %j, a key the database may match to a protected row', async (key) => {
      const { strapi, create } = createStrapi({ mfaFlag: true });

      await restoreConfigs(strapi, coreStoreRow(key));

      expect(create).not.toHaveBeenCalled();
    });

    it('writes a case or padding variant of core_admin_auth with the flag off', async () => {
      const { strapi, create } = createStrapi({ mfaFlag: false });

      await restoreConfigs(strapi, coreStoreRow('CORE_ADMIN_AUTH '));

      expect(create).toHaveBeenCalledTimes(1);
    });

    it('writes keys that only share a prefix with a protected one', async () => {
      const { strapi, create } = createStrapi({ mfaFlag: true });

      await restoreConfigs(strapi, coreStoreRow('core_admin_auth_extra'));
      await restoreConfigs(strapi, coreStoreRow('core_admin_security-settings-copy'));

      expect(create).toHaveBeenCalledTimes(2);
    });

    it('skips core_admin_auth with the flag on', async () => {
      const { strapi, create } = createStrapi({ mfaFlag: true });

      await restoreConfigs(strapi, coreStoreRow('core_admin_auth'));

      expect(create).not.toHaveBeenCalled();
    });

    it('writes core_admin_auth with the flag off, as before', async () => {
      const { strapi, create } = createStrapi({ mfaFlag: false });

      await restoreConfigs(strapi, coreStoreRow('core_admin_auth'));

      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0].data).toMatchObject({ key: 'core_admin_auth' });
    });

    it('writes other core_store rows', async () => {
      const { strapi, create } = createStrapi({ mfaFlag: true });

      await restoreConfigs(strapi, coreStoreRow('core_admin_project-settings'));
      await restoreConfigs(strapi, coreStoreRow('plugin_upload_settings'));

      expect(create).toHaveBeenCalledTimes(2);
    });
  });

  describe('clearing configuration before a restore', () => {
    it.each([
      [false, MFA_KEYS],
      [true, [...MFA_KEYS, 'core_admin_auth']],
    ])('with the flag %s keeps the protected keys and clears the rest', async (mfaFlag, kept) => {
      const { strapi, query, deleteMany } = createStrapi({ mfaFlag });

      await deleteRecords(strapi, { configuration: { coreStore: true, webhook: true } });

      const coreStoreCall = query.mock.calls.findIndex(([uid]) => uid === 'strapi::core-store');
      const webhookCall = query.mock.calls.findIndex(([uid]) => uid === 'strapi::webhook');
      expect(coreStoreCall).toBeGreaterThanOrEqual(0);
      expect(webhookCall).toBeGreaterThanOrEqual(0);

      expect(deleteMany).toHaveBeenCalledWith({ where: { key: { $notIn: kept } } });
      expect(deleteMany).toHaveBeenCalledWith({});
    });
  });
});
