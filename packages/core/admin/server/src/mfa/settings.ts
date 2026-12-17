import type { Core } from '@strapi/types';
import type {
  MfaEnforcement,
  MfaEnforcementMode,
  PasskeySettings,
  TrustedDeviceSettings,
} from '../../../shared/contracts/security-settings';
import { readAdminStoreValue, writeAdminStoreValue, type AdminStoreKey } from './admin-store';

/**
 * The organisation's two-factor policy, as stored in the `security-settings` document of the admin
 * `core_store` scope: the one place that reads it. The mfa service, the security-settings service
 * and the passkey module all depend on this module, and on nothing of each other's, for it.
 *
 * `readSecurityPolicy` reads the document once and parses all three parts; a caller that needs
 * more than one part reads it that way rather than once per part. The single-part readers are for
 * the paths that need only one.
 */

export const SECURITY_SETTINGS_KEY = 'security-settings' satisfies AdminStoreKey;

export const MFA_ENFORCEMENT_MODES: readonly MfaEnforcementMode[] = ['off', 'optional', 'required'];

export const DEFAULT_MFA_ENFORCEMENT: MfaEnforcement = { mode: 'off', graceDays: 7 };

export const MIN_GRACE_DAYS = 1;
export const MAX_GRACE_DAYS = 30;

export const DEFAULT_TRUSTED_DEVICES: TrustedDeviceSettings = { enabled: true, days: 30 };

export const MIN_TRUST_DAYS = 1;
export const MAX_TRUST_DAYS = 90;

export const DEFAULT_PASSKEYS: PasskeySettings = { enabled: true };

/** `requiredRoles` lives on `admin::role`, not here. */
export interface StoredSecuritySettings {
  mfa?: Partial<MfaEnforcement>;
  trustedDevices?: Partial<TrustedDeviceSettings>;
  passkeys?: Partial<PasskeySettings>;
}

const isMode = (value: unknown): value is MfaEnforcementMode =>
  typeof value === 'string' && (MFA_ENFORCEMENT_MODES as readonly string[]).includes(value);

const isGraceDays = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= MIN_GRACE_DAYS &&
  value <= MAX_GRACE_DAYS;

const isTrustDays = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= MIN_TRUST_DAYS &&
  value <= MAX_TRUST_DAYS;

type WarnableKey =
  | 'mode'
  | 'graceDays'
  | 'trustedDevices.enabled'
  | 'trustedDevices.days'
  | 'passkeys.enabled'
  | 'webauthn.rp';

/** The readers run on every session issue, so a persistently corrupt row would otherwise warn on
 * every login. Once per key per process instead. */
const warnedKeys = new Set<WarnableKey>();

/**
 * Exported so `resolveWebauthnRp` dedupes through the same surface. `level` and `prefix` exist for
 * that caller: an RP misconfiguration is an operator error with an action attached, and a config
 * fault rather than a stored-value one.
 */
export const warnOnce = (
  strapi: Core.Strapi,
  key: WarnableKey,
  message: string,
  level: 'warn' | 'error' = 'warn',
  prefix = '[security-settings]'
): void => {
  if (warnedKeys.has(key)) {
    return;
  }
  warnedKeys.add(key);
  const noun = level === 'error' ? 'message' : 'warning';
  strapi.log[level](`${prefix} ${message} (this ${noun} is logged once per process).`);
};

/** Test-only: clears the per-process dedupe. */
export const resetSecuritySettingsWarnings = (): void => {
  warnedKeys.clear();
};

/** A bad value falls back to the default for that key and warns once. */
const parseMfaEnforcement = (
  strapi: Core.Strapi,
  stored: StoredSecuritySettings | null
): MfaEnforcement => {
  const mfa = stored?.mfa ?? {};

  const mode = isMode(mfa.mode) ? mfa.mode : DEFAULT_MFA_ENFORCEMENT.mode;
  const graceDays = isGraceDays(mfa.graceDays) ? mfa.graceDays : DEFAULT_MFA_ENFORCEMENT.graceDays;

  if (mfa.mode !== undefined && !isMode(mfa.mode)) {
    warnOnce(
      strapi,
      'mode',
      `stored mfa.mode is not one of ${MFA_ENFORCEMENT_MODES.join(', ')}; using "${mode}"`
    );
  }
  if (mfa.graceDays !== undefined && !isGraceDays(mfa.graceDays)) {
    warnOnce(
      strapi,
      'graceDays',
      `stored mfa.graceDays is not an integer in ${MIN_GRACE_DAYS}..${MAX_GRACE_DAYS}; using ${graceDays}`
    );
  }

  return { mode, graceDays };
};

/** Same tolerance as `parseMfaEnforcement`. The fallback is the default rather than `false`,
 * because a corrupt value is not a decision to turn the feature off. */
const parseTrustedDeviceSettings = (
  strapi: Core.Strapi,
  stored: StoredSecuritySettings | null
): TrustedDeviceSettings => {
  const raw = stored?.trustedDevices ?? {};

  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_TRUSTED_DEVICES.enabled;
  const days = isTrustDays(raw.days) ? raw.days : DEFAULT_TRUSTED_DEVICES.days;

  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    warnOnce(
      strapi,
      'trustedDevices.enabled',
      `stored trustedDevices.enabled is not a boolean; using ${enabled}`
    );
  }
  if (raw.days !== undefined && !isTrustDays(raw.days)) {
    warnOnce(
      strapi,
      'trustedDevices.days',
      `stored trustedDevices.days is not an integer in ${MIN_TRUST_DAYS}..${MAX_TRUST_DAYS}; using ${days}`
    );
  }

  return { enabled, days };
};

/**
 * Same tolerance as the other two readers. Falling back to `enabled: true` also means this can
 * never manufacture the "policy off with rows still present" state the verify route defends
 * against.
 */
const parsePasskeySettings = (
  strapi: Core.Strapi,
  stored: StoredSecuritySettings | null
): PasskeySettings => {
  const raw = stored?.passkeys ?? {};

  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_PASSKEYS.enabled;

  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    warnOnce(
      strapi,
      'passkeys.enabled',
      `stored passkeys.enabled is not a boolean; using ${enabled}`
    );
  }

  return { enabled };
};

const isStoredSettings = (value: unknown): value is StoredSecuritySettings =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The stored document, by exact key, or null when there is none (or it is not an object). */
const readStoredSettings = async (strapi: Core.Strapi): Promise<StoredSecuritySettings | null> => {
  const stored = await readAdminStoreValue(strapi, SECURITY_SETTINGS_KEY);
  return isStoredSettings(stored) ? stored : null;
};

export interface SecurityPolicy {
  mfa: MfaEnforcement;
  trustedDevices: TrustedDeviceSettings;
  passkeys: PasskeySettings;
}

/** The whole policy from one read of the document. */
export const readSecurityPolicy = async (strapi: Core.Strapi): Promise<SecurityPolicy> => {
  const stored = await readStoredSettings(strapi);
  return {
    mfa: parseMfaEnforcement(strapi, stored),
    trustedDevices: parseTrustedDeviceSettings(strapi, stored),
    passkeys: parsePasskeySettings(strapi, stored),
  };
};

/**
 * Read on every session issue, so it must never throw on a corrupt row: a bad value falls back to
 * the default for that key, which is `off` rather than anything that could lock a user out.
 *
 * This is the stored mode, which enforcement acts on. `getSettings` is what reports it: there,
 * `optional` with no role flagged reads as `off`.
 */
export const readMfaEnforcement = async (strapi: Core.Strapi): Promise<MfaEnforcement> =>
  parseMfaEnforcement(strapi, await readStoredSettings(strapi));

export const readTrustedDeviceSettings = async (
  strapi: Core.Strapi
): Promise<TrustedDeviceSettings> =>
  parseTrustedDeviceSettings(strapi, await readStoredSettings(strapi));

export const readPasskeySettings = async (strapi: Core.Strapi): Promise<PasskeySettings> =>
  parsePasskeySettings(strapi, await readStoredSettings(strapi));

/** The document is always written whole. */
export const writeSecuritySettings = async (
  strapi: Core.Strapi,
  value: Required<StoredSecuritySettings>
): Promise<void> => {
  await writeAdminStoreValue(strapi, SECURITY_SETTINGS_KEY, value);
};
