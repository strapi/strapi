import { describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { Writable } from 'stream';

import {
  createConfigurationWriteStream,
  deleteRecords,
  restoreConfigs,
} from '../strategies/restore';
import { getProtectedCoreStoreKeys, isProtectedCoreStoreKey } from '../../../transfer-policy';
import type { IConfiguration, Transaction } from '../../../../types';

vi.mock('../../../utils/project-settings-logos', () => ({
  restoreProjectSettingsRow: vi.fn(async (_strapi: unknown, row: unknown) => row),
}));

const MFA_KEYS = ['core_admin_security-settings', 'core_admin_mfa-feature-state'];

/**
 * `matches` stands in for the database's collation: the stored keys a lookup of the incoming key
 * returns (MySQL's default matches across case, accents, width and trailing spaces).
 */
const createStrapi = ({
  mfaFlag,
  matches = () => [],
}: {
  mfaFlag: boolean;
  matches?: (key: string) => string[];
}) => {
  const create = vi.fn(async ({ data }: { data: unknown }) => data);
  const deleteMany = vi.fn(async () => ({ count: 0 }));
  const findMany = vi.fn(async ({ where }: { where: { key: string } }) =>
    matches(where.key).map((key) => ({ key }))
  );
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

    it.each([
      ['accented', 'core_admin_s\u00e9curity-settings'],
      ['decomposed accent', 'core_admin_se\u0301curity-settings'],
      ['fullwidth', '\uff43\uff4f\uff52\uff45_admin_security-settings'],
      ['fullwidth and upper case', 'CORE_ADMIN_\uff21\uff35\uff34\uff28'],
    ])('skips an %s variant before asking the database', async (_label, key) => {
      const { strapi, create, findMany } = createStrapi({ mfaFlag: true });

      await expect(restoreConfigs(strapi, coreStoreRow(key))).resolves.toEqual({ skipped: key });

      expect(findMany).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    it('skips a key the database matches to a protected row', async () => {
      // A dotless i survives the JS fold; an accent-insensitive collation can still match it
      const key = 'core_admin_secur\u0131ty-settings';
      const { strapi, create, findMany } = createStrapi({
        mfaFlag: false,
        matches: (incoming) => (incoming === key ? ['core_admin_security-settings'] : []),
      });

      await expect(restoreConfigs(strapi, coreStoreRow(key))).resolves.toEqual({ skipped: key });

      expect(findMany).toHaveBeenCalledWith({ select: ['key'], where: { key } });
      expect(create).not.toHaveBeenCalled();
    });

    it('writes a key the database matches only to rows that are not protected', async () => {
      const { strapi, create } = createStrapi({
        mfaFlag: true,
        matches: () => ['plugin_upload_settings', 'core_admin_security-settings-copy'],
      });

      await restoreConfigs(strapi, coreStoreRow('plugin_upload_settings'));

      expect(create).toHaveBeenCalledTimes(1);
    });

    it('logs one warning listing the skipped keys at the end of the stream', async () => {
      const { strapi, create, warn } = createStrapi({ mfaFlag: true });
      const stream = (await createConfigurationWriteStream(strapi, {
        attach: async (fn: () => Promise<void>) => fn(),
      } as unknown as Transaction)) as Writable;
      const done = new Promise((resolve) => {
        stream.on('finish', resolve);
      });

      for (const key of [
        'core_admin_auth',
        'plugin_upload_settings',
        'CORE_ADMIN_SECURITY-SETTINGS',
      ]) {
        stream.write(coreStoreRow(key));
      }
      stream.end();
      await done;

      expect(create).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('"core_admin_auth", "CORE_ADMIN_SECURITY-SETTINGS"');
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
