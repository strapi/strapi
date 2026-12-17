import { describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { Writable } from 'stream';

import {
  createConfigurationWriteStream,
  deleteRecords,
  restoreConfigs,
} from '../strategies/restore';
import { checkCoreStoreKey, getProtectedCoreStoreKeys } from '../../../transfer-policy';
import type { IConfiguration, Transaction } from '../../../../types';

vi.mock('../../../utils/project-settings-logos', () => ({
  restoreProjectSettingsRow: vi.fn(async (_strapi: unknown, row: unknown) => row),
}));

const MFA_KEYS = ['core_admin_security-settings', 'core_admin_mfa-feature-state'];

const createStrapi = ({ mfaFlag }: { mfaFlag: boolean }) => {
  const create = vi.fn(async ({ data }: { data: unknown }) => data);
  const deleteMany = vi.fn(async () => ({ count: 0 }));
  const findMany = vi.fn(async () => []);
  const warn = vi.fn();
  const query = vi.fn(() => ({ create, deleteMany, findMany }));

  const strapi = {
    contentTypes: {},
    features: {
      future: { isEnabled: vi.fn((name: string) => mfaFlag && name === 'unstableAdminMfa') },
    },
    get: vi.fn(() => ({ get: () => [] })),
    db: { query },
    log: { warn },
  } as unknown as Core.Strapi;

  return { strapi, query, create, deleteMany, findMany, warn };
};

/** Keys from an export of a real app: each must still go through. */
const REAL_KEYS = [
  'model_def_plugin::users-permissions.user',
  'model_def_strapi::core-store',
  'plugin_content_manager_configuration_content_types::api::article.article',
  'plugin_content_manager_configuration_components::shared.seo',
  'plugin_upload_settings',
  'plugin_upload_metrics',
  'plugin_users-permissions_grant',
  'plugin_users-permissions_advanced',
  'plugin_i18n_default_locale',
  'core_admin_project-settings',
  'core_persisted_tables',
  'strapi_content_types_schema',
  'ee_disabled_users',
  'homepage-layout:7',
];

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

  describe('checkCoreStoreKey', () => {
    it('refuses what is not a string', () => {
      const { strapi } = createStrapi({ mfaFlag: true });

      expect(checkCoreStoreKey(strapi, undefined)).toBe('invalid');
      expect(checkCoreStoreKey(strapi, 42)).toBe('invalid');
    });

    it.each(REAL_KEYS)('allows %s', (key) => {
      const { strapi } = createStrapi({ mfaFlag: true });

      expect(checkCoreStoreKey(strapi, key)).toBe('allowed');
    });
  });

  describe('writing configuration', () => {
    it.each(MFA_KEYS)('skips %s whatever the flag', async (key) => {
      for (const mfaFlag of [false, true]) {
        const { strapi, create } = createStrapi({ mfaFlag });

        await expect(restoreConfigs(strapi, coreStoreRow(key))).resolves.toEqual({ skipped: key });

        expect(create).not.toHaveBeenCalled();
      }
    });

    it.each([
      'CORE_ADMIN_SECURITY-SETTINGS',
      'Core_Admin_Security-Settings',
      'core_admin_MFA-feature-state',
      'CORE_ADMIN_AUTH',
    ])('skips the mixed-case variant %j', async (key) => {
      const { strapi, create } = createStrapi({ mfaFlag: true });

      await expect(restoreConfigs(strapi, coreStoreRow(key))).resolves.toEqual({ skipped: key });

      expect(create).not.toHaveBeenCalled();
    });

    it.each([
      ['padded', 'core_admin_security-settings '],
      ['led by a space', ' core_admin_auth'],
      ['with a tab', 'core_admin_auth\t'],
      ['accented', 'core_admin_s\u00e9curity-settings'],
      ['with a combining accent', 'core_admin_se\u0301curity-settings'],
      ['with a dotless i', 'core_admin_secur\u0131ty-settings'],
      ['fullwidth', '\uff43\uff4f\uff52\uff45_admin_security-settings'],
      ['fullwidth and upper case', 'CORE_ADMIN_\uff21\uff35\uff34\uff28'],
      ['with a zero-width space', 'core_admin_auth\u200b'],
      ['empty', ''],
      ['with a character Strapi keys never use', 'plugin_upload_settings?'],
    ])('skips a key %s with the flag on', async (_label, key) => {
      const { strapi, create, findMany } = createStrapi({ mfaFlag: true });

      await expect(restoreConfigs(strapi, coreStoreRow(key))).resolves.toEqual({
        skipped: key,
      });

      expect(create).not.toHaveBeenCalled();
      // Decided from the key alone, not from what the destination holds
      expect(findMany).not.toHaveBeenCalled();
    });

    it.each([
      ['padded', 'core_admin_security-settings '],
      ['accented', 'core_admin_s\u00e9curity-settings'],
      ['with a combining accent', 'core_admin_se\u0301curity-settings'],
      ['with a dotless i', 'core_admin_secur\u0131ty-settings'],
      ['fullwidth', '\uff43\uff4f\uff52\uff45_admin_security-settings'],
      ['with a zero-width space', 'core_admin_mfa-feature-state\u200b'],
      ['with a control character', 'core_admin_security-settings\u0001'],
      ['with a soft hyphen', 'core_admin_secu\u00adrity-settings'],
      ['with other separators', 'core admin security settings'],
      ['with a stroke letter', 'core_a\u0111min_security-settings'],
      ['with any other non-ASCII character', 'plugin_\u00e6sthetics_settings'],
    ])('skips a key %s with the flag off too', async (_label, key) => {
      const { strapi, create } = createStrapi({ mfaFlag: false });

      await expect(restoreConfigs(strapi, coreStoreRow(key))).resolves.toEqual({ skipped: key });

      expect(create).not.toHaveBeenCalled();
    });

    // With the flag off the admin never reads the protected keys, so transfers keep every other
    // key exactly as before.
    it('writes a key with characters Strapi keys never use when the flag is off', async () => {
      const key = 'plugin_custom settings?';
      const { strapi, create } = createStrapi({ mfaFlag: false });

      await restoreConfigs(strapi, coreStoreRow(key));

      expect(create).toHaveBeenCalled();
    });

    it('skips core_admin_auth with the flag on', async () => {
      const { strapi, create } = createStrapi({ mfaFlag: true });

      await restoreConfigs(strapi, coreStoreRow('core_admin_auth'));

      expect(create).not.toHaveBeenCalled();
    });

    it.each(['core_admin_auth', 'CORE_ADMIN_AUTH'])(
      'writes %s with the flag off, as before',
      async (key) => {
        const { strapi, create } = createStrapi({ mfaFlag: false });

        await restoreConfigs(strapi, coreStoreRow(key));

        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0][0].data).toMatchObject({ key });
      }
    );

    it('writes keys that only share a prefix with a protected one', async () => {
      const { strapi, create } = createStrapi({ mfaFlag: true });

      await restoreConfigs(strapi, coreStoreRow('core_admin_auth_extra'));
      await restoreConfigs(strapi, coreStoreRow('core_admin_security-settings-copy'));

      expect(create).toHaveBeenCalledTimes(2);
    });

    it('writes every real key of a sample export', async () => {
      const { strapi, create } = createStrapi({ mfaFlag: true });

      for (const key of REAL_KEYS) {
        await restoreConfigs(strapi, coreStoreRow(key));
      }

      expect(create).toHaveBeenCalledTimes(REAL_KEYS.length);
    });

    it('logs one warning listing the skipped keys at the end of the stream', async () => {
      const { strapi, create, warn } = createStrapi({ mfaFlag: true });
      const stream = (await createConfigurationWriteStream(strapi, {
        attach: async (fn: () => Promise<void>) => fn(),
      } as unknown as Transaction)) as Writable;
      const done = new Promise((resolve) => {
        stream.on('finish', resolve);
      });

      for (const key of ['core_admin_auth', 'plugin_upload_settings', 'core_admin_auth ']) {
        stream.write(coreStoreRow(key));
      }
      stream.end();
      await done;

      expect(create).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('"core_admin_auth", "core_admin_auth "');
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

    it('keeps the protected keys when the entities path clears strapi::core-store', async () => {
      // core_store is an internal model: a full restore clears it with the other models
      const { strapi, query, deleteMany } = createStrapi({ mfaFlag: true });
      (strapi.get as ReturnType<typeof vi.fn>).mockReturnValue({
        get: () => [{ uid: 'strapi::core-store' }, { uid: 'strapi::webhook' }],
      });

      await deleteRecords(strapi, { configuration: { coreStore: false, webhook: false } });

      expect(query.mock.calls.map(([uid]) => uid)).toEqual([
        'strapi::core-store',
        'strapi::webhook',
      ]);
      expect(deleteMany).toHaveBeenCalledWith({
        where: { key: { $notIn: [...MFA_KEYS, 'core_admin_auth'] } },
      });
      expect(deleteMany).toHaveBeenCalledWith({});
    });
  });
});
