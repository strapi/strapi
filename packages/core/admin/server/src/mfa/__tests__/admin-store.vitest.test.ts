import { describe, test, expect, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { readAdminStoreValue, writeAdminStoreValue } from '../admin-store';
import { readMfaEnforcement, readSecurityPolicy } from '../settings';

type Row = {
  id: number;
  key: string;
  value: string | null;
  type: string | null;
  environment: null;
  tag: null;
};

/**
 * A `strapi::core-store` double whose `findMany` matches the key as a case- and accent-insensitive
 * collation with trailing-space padding would (MySQL's default): what a lookalike row exploits.
 */
const buildStore = (rows: Array<Omit<Row, 'environment' | 'tag'>>) => {
  const stored: Row[] = rows.map((row) => ({ ...row, environment: null, tag: null }));
  const fold = (key: string) =>
    key.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ +$/, '');
  const query = {
    findMany: vi.fn(async ({ where }: { where: { key: string } }) =>
      stored.filter((row) => fold(row.key) === fold(where.key)).map((row) => ({ ...row }))
    ),
    update: vi.fn(async ({ where, data }: { where: { id: number }; data: Partial<Row> }) => {
      Object.assign(
        stored.find((row) => row.id === where.id)!,
        data
      );
    }),
    create: vi.fn(async ({ data }: { data: Row }) => {
      stored.push({ ...data, id: stored.length + 100 });
    }),
  };
  const strapi = {
    db: { query: vi.fn(() => query) },
    log: { warn: vi.fn(), error: vi.fn() },
  } as unknown as Core.Strapi;
  return { strapi, query, stored };
};

const json = (value: unknown) => ({ value: JSON.stringify(value), type: typeof value });

const LOOKALIKES = [
  'core_admin_Security-Settings',
  'core_admin_security-settings ',
  'core_admin_sécurity-settings',
  'core_admin_ｓecurity-settings',
];

describe('admin store by exact key', () => {
  test.each(LOOKALIKES)('a lookalike row %j is never read as the policy', async (key) => {
    const { strapi } = buildStore([{ id: 1, key, ...json({ mfa: { mode: 'off' } }) }]);

    await expect(readAdminStoreValue(strapi, 'security-settings')).resolves.toBeNull();
  });

  test('the exact row is read when lookalikes are returned beside it', async () => {
    const { strapi } = buildStore([
      { id: 1, key: 'core_admin_SECURITY-SETTINGS', ...json({ mfa: { mode: 'off' } }) },
      { id: 2, key: 'core_admin_security-settings', ...json({ mfa: { mode: 'required' } }) },
      { id: 3, key: 'core_admin_security-settings ', ...json({ mfa: { mode: 'off' } }) },
    ]);

    await expect(readAdminStoreValue(strapi, 'security-settings')).resolves.toEqual({
      mfa: { mode: 'required' },
    });
  });

  test('reads the scope strapi.store uses: no environment, no tag', async () => {
    const { strapi, query } = buildStore([]);

    await readAdminStoreValue(strapi, 'mfa-feature-state');

    expect(query.findMany).toHaveBeenCalledWith({
      where: { key: 'core_admin_mfa-feature-state', environment: null, tag: null },
    });
  });

  test('decodes as the core store does', async () => {
    const { strapi } = buildStore([
      { id: 1, key: 'core_admin_auth', ...json({ providers: { ssoLockedRoles: ['1'] } }) },
      { id: 2, key: 'core_admin_mfa-feature-state', value: 'not json', type: 'object' },
    ]);

    await expect(readAdminStoreValue(strapi, 'auth')).resolves.toEqual({
      providers: { ssoLockedRoles: ['1'] },
    });
    // The core store reads an unparsable value as a date, never throws
    await expect(readAdminStoreValue(strapi, 'mfa-feature-state')).resolves.toBeInstanceOf(Date);
  });

  test('a write updates the exact row and leaves a lookalike alone', async () => {
    const { strapi, stored } = buildStore([
      { id: 1, key: 'core_admin_Mfa-Feature-State', ...json({ enabled: false }) },
      { id: 2, key: 'core_admin_mfa-feature-state', ...json({ enabled: false }) },
    ]);

    await writeAdminStoreValue(strapi, 'mfa-feature-state', { enabled: true });

    expect(stored).toEqual([
      expect.objectContaining({ id: 1, value: JSON.stringify({ enabled: false }) }),
      expect.objectContaining({ id: 2, value: JSON.stringify({ enabled: true }), type: 'object' }),
    ]);
  });

  test('with only lookalikes, a write creates the real key and leaves them untouched', async () => {
    const { strapi, stored, query } = buildStore([
      { id: 1, key: 'core_admin_SECURITY-SETTINGS', ...json({ mfa: { mode: 'off' } }) },
    ]);

    await writeAdminStoreValue(strapi, 'security-settings', { mfa: { mode: 'required' } });

    expect(query.update).not.toHaveBeenCalled();
    expect(stored).toEqual([
      expect.objectContaining({ id: 1, key: 'core_admin_SECURITY-SETTINGS' }),
      {
        id: expect.any(Number),
        key: 'core_admin_security-settings',
        environment: null,
        tag: null,
        value: JSON.stringify({ mfa: { mode: 'required' } }),
        type: 'object',
      },
    ]);
    await expect(readAdminStoreValue(strapi, 'security-settings')).resolves.toEqual({
      mfa: { mode: 'required' },
    });
  });
});

describe('the security policy reader', () => {
  test('a lookalike row gives the defaults, not its values', async () => {
    const { strapi } = buildStore([
      {
        id: 1,
        key: 'core_admin_Security-Settings',
        ...json({
          mfa: { mode: 'required', graceDays: 3 },
          trustedDevices: { enabled: false, days: 5 },
          passkeys: { enabled: false },
        }),
      },
    ]);

    await expect(readSecurityPolicy(strapi)).resolves.toEqual({
      mfa: { mode: 'off', graceDays: 7 },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: true },
    });
  });

  test('reads the document once for the whole policy', async () => {
    const { strapi, query } = buildStore([
      {
        id: 1,
        key: 'core_admin_security-settings',
        ...json({ mfa: { mode: 'required', graceDays: 3 }, passkeys: { enabled: false } }),
      },
    ]);

    await expect(readSecurityPolicy(strapi)).resolves.toEqual({
      mfa: { mode: 'required', graceDays: 3 },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: false },
    });
    expect(query.findMany).toHaveBeenCalledTimes(1);
  });

  test('a single-part reader takes the exact row too', async () => {
    const { strapi } = buildStore([
      { id: 1, key: 'core_admin_security-settings ', ...json({ mfa: { mode: 'off' } }) },
      { id: 2, key: 'core_admin_security-settings', ...json({ mfa: { mode: 'required' } }) },
    ]);

    await expect(readMfaEnforcement(strapi)).resolves.toEqual({ mode: 'required', graceDays: 7 });
  });
});
