import { toString } from 'lodash';
import type { Core } from '@strapi/types';

/**
 * The `core_store` rows the two-factor code reads and writes (the admin scope: `security-settings`,
 * `mfa-feature-state`, and `auth` where enforcement reads the SSO-locked roles), by *exact* key.
 *
 * `strapi.store().get()` matches the key in SQL, and under a case- or accent-insensitive collation
 * (MySQL's default) `core_admin_Security-Settings`, a fullwidth or accented spelling, or the key
 * with trailing spaces matches too. A policy read must never take such a row for the real one: the
 * rows are read by key, and only a row whose stored key is byte-for-byte the requested one counts.
 * No exact match reads as a missing row. A write updates the exact row, or creates it beside any
 * lookalikes, which it leaves untouched.
 *
 * Values are encoded and decoded as the core store does, so `strapi.store()` reads what this
 * writes and the reverse.
 */

const CORE_STORE_UID = 'strapi::core-store';

/** The admin scope of `strapi.store({ type: 'core', name: 'admin' })`. */
const ADMIN_KEY_PREFIX = 'core_admin_';

export type AdminStoreKey = 'security-settings' | 'mfa-feature-state' | 'auth';

interface CoreStoreRow {
  id: number | string;
  key: string;
  value: string | null;
  type: string | null;
}

const fullKeyOf = (key: AdminStoreKey): string => `${ADMIN_KEY_PREFIX}${key}`;

const coreStore = (strapi: Core.Strapi) => strapi.db.query(CORE_STORE_UID);

/** The scope `strapi.store` uses for a key with no environment and no tag. */
const whereKey = (fullKey: string) => ({ key: fullKey, environment: null, tag: null });

const exactRow = async (strapi: Core.Strapi, fullKey: string): Promise<CoreStoreRow | null> => {
  const rows = (await coreStore(strapi).findMany({ where: whereKey(fullKey) })) as CoreStoreRow[];
  return rows.find((row) => row.key === fullKey) ?? null;
};

/** As the core store decodes a row. */
const decode = (row: CoreStoreRow): unknown => {
  if (
    row.type === 'object' ||
    row.type === 'array' ||
    row.type === 'boolean' ||
    row.type === 'string'
  ) {
    try {
      return JSON.parse(row.value ?? '');
    } catch {
      return new Date(row.value ?? '');
    }
  }
  if (row.type === 'number') {
    return Number(row.value);
  }
  return null;
};

/** The value stored under `key` in the admin scope, or null when no row has exactly that key. */
export const readAdminStoreValue = async (
  strapi: Core.Strapi,
  key: AdminStoreKey
): Promise<unknown> => {
  const row = await exactRow(strapi, fullKeyOf(key));
  return row ? decode(row) : null;
};

/** Writes `value` under exactly `key` in the admin scope. Lookalike rows are left as they are. */
export const writeAdminStoreValue = async (
  strapi: Core.Strapi,
  key: AdminStoreKey,
  value: unknown
): Promise<void> => {
  const fullKey = fullKeyOf(key);
  const encoded = { value: JSON.stringify(value) || toString(value), type: typeof value };
  const row = await exactRow(strapi, fullKey);

  if (row) {
    await coreStore(strapi).update({ where: { id: row.id }, data: encoded });
    return;
  }

  await coreStore(strapi).create({ data: { ...whereKey(fullKey), ...encoded } });
};
