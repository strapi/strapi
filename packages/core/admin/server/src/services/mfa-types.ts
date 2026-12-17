import type { Core, Data } from '@strapi/types';
import type { MfaEventType } from '../../../shared/contracts/mfa';

/**
 * The types and constants the two-factor modules share. The `admin::mfa` service re-exports what
 * other code uses, so nothing outside the `mfa-*` modules imports from here directly.
 */

export const USER_UID = 'admin::user';

export const MAX_TOTP_CODE_LENGTH = 8;

/** `core_store` key (admin scope) recording whether the feature was on at the last boot. */
export const FEATURE_STATE_KEY = 'mfa-feature-state' as const;

export const RECOVERY_CODE_LENGTH = 10;

/** The most `admin::mfa-event` rows `pruneEvents` keeps per account. The attempt counter is a
 * column on `admin::mfa-user-state`, so pruning never changes what the throttle sees. */
export const MAX_EVENTS_PER_USER = 500;

/** How many rows the profile's "Recent security events" lists. */
export const RECENT_EVENTS_LIMIT = 20;

export type { MfaEventType };

/** Every field is optional, so an undeclared key is only rejected in a literal passed directly.
 * "Nothing declared here is a secret", not "nothing else reaches the database". */
export type MfaEventMetadata = {
  loginAt?: string;
  deviceName?: string;
  via?: 'cli';
  graceUntil?: string;
  byUserId?: string;
  days?: number;
  count?: number;
};

export type VerifyChallengeResult =
  /** `pendingPasswordHash` is set when the challenge came from a password reset: see
   * `createChallenge`. */
  | { ok: true; userId: string; pendingPasswordHash?: string }
  | { ok: false; reason: 'unusable' | 'exhausted' | 'invalid' | 'throttled' };

/**
 * Which code check an attempt belongs to. Both charge the account's one counter. A wrong code
 * during setup is not a security event: the user is holding the phone and typing the code
 * themselves. So it writes no event row and never reaches the in-app surfaces (the security
 * notice, the events list); the hub event still fires, so the audit log records it.
 */
export type AttemptKind = 'challenge' | 'setup';

/** See `reserveAttempt`. */
export interface AttemptReservation {
  /** Keep the reserved attempt as this check's failure, and send the notice. */
  spend(): void;
  /** Give the reserved attempt back unless it was spent; record the notice row if it was.
   * Idempotent. */
  settle(): Promise<void>;
}

export type EnforceOutcome =
  { outcome: 'none' } | { outcome: 'grace'; graceUntil: Date } | { outcome: 'refused' };

/** Roles are optional: the login path does not populate them, so the resolver loads them rather
 * than read "not populated" as "no roles". */
export type AdminUserRow = {
  id: Data.ID;
  password?: string | null;
  roles?: Array<{ id: Data.ID }> | null;
};

/** A row of `admin::mfa-user-state`: the enforcement stamps and the pending passkey ceremony. */
export type MfaUserStateRow = {
  id: Data.ID;
  userId: Data.ID;
  graceUntil?: string | Date | null;
  lockedAt?: string | Date | null;
  failedAttempts?: number | string | null;
  failedAttemptsWindowStartedAt?: string | Date | null;
  passkeyRegistrationChallenge?: string | null;
  passkeyRegistrationChallengeExpiresAt?: string | Date | null;
};

/** What the users list, `/mfa/me` and the CLI show of an account's two-factor state. */
export type MfaUserSummary = {
  /** When the account's earliest active factor was activated; null when it has none. */
  enabledAt: Date | null;
  graceUntil: Date | null;
  lockedAt: Date | null;
  /** The active factors: the authenticator app, and how many passkeys (stored, whatever the
   * passkey policy says). */
  factors: { totp: boolean; passkeys: number };
};

/** Which ways through a login challenge an account has. See `MfaChallengeResponse`. */
export type ChallengeFactors = { totp: boolean; passkey: boolean; recoveryCode: boolean };

/** What removing the authenticator app did: `lastFactor` when the account has no factor left. */
export type RemoveTotpResult = { lastFactor: boolean };

/**
 * How an account holder's own removal ends when it leaves the account with no factor. The caller's
 * session (`keepSessionId`) stays signed in and every other device is signed out; without one,
 * every device is. `metadata` is the request context recorded on the `disabled` event.
 */
export type OwnFactorRemoval = { keepSessionId?: string; metadata?: MfaEventMetadata };

export type TotpFactorRow = {
  id: Data.ID;
  userId: Data.ID;
  status: 'pending' | 'active';
  secret?: string | null;
  /** `biginteger` reads back as a string on some dialects. */
  lastUsedStep?: string | number | null;
  activatedAt?: string | Date | null;
};

export const toDate = (value: string | Date | null | undefined): Date | null =>
  value ? new Date(value) : null;

/** `userId` columns are integers referencing `admin_users.id`. */
export const userIdOf = (userId: Data.ID): number => Number(userId);

export interface EncryptionLike {
  encrypt(value: string): string | null;
  decrypt(value: string): string | null;
}

export interface AuthLike {
  validatePassword(password: string, hash: string): Promise<boolean>;
  hashPassword(password: string): Promise<string>;
}

export interface MfaServiceDeps {
  strapi: Core.Strapi;
  encryption: EncryptionLike;
  auth: AuthLike;
}
