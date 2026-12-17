import crypto from 'node:crypto';
import { errors } from '@strapi/utils';
import type { Core, Data } from '@strapi/types';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  normaliseRecoveryCode,
  verifyTotp,
} from '../utils/totp';
import { MFA_DEFAULTS, validateMfaConfig, type MfaConfig } from '../config/mfa';
import mfaChangedTemplate from '../config/email-templates/mfa-changed';
import type {
  MfaAuditOnlyNotice,
  MfaEventNotice,
  MfaEventType,
  MfaRecentEvent,
} from '../../../shared/contracts/mfa';
import {
  readMfaEnforcement,
  readPasskeySettings,
  readTrustedDeviceSettings,
} from './security-settings';
import type {
  MfaEnforcement,
  MfaEnforcementMode,
} from '../../../shared/contracts/security-settings';
import { createTrustedDevices, hashTrustToken } from './mfa-trusted-devices';
import { createPasskeys, PASSKEYS_DISABLED, PASSKEY_NEEDS_ENROLMENT } from './mfa-passkeys';
import { createStepUp } from './mfa-step-up';
import { signOutOtherLogins } from './mfa-sessions';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';
import { sessionFamilyOf, type AdminSessionFamily } from '../../../shared/utils/session-auth';
import { FUTURE_FLAG, isMfaFlagOn } from '../mfa/flag';
import { createMfaQuery } from '../mfa/query';
import {
  CHALLENGE_UID,
  EVENT_UID,
  FACTOR_UID,
  RECOVERY_CODE_UID,
  ROLE_REQUIREMENT_UID,
  STEP_UP_UID,
  TRUSTED_DEVICE_UID,
  USER_STATE_UID,
} from '../mfa/models';

const { ApplicationError, PolicyError, RateLimitError, ValidationError } = errors;

export { FUTURE_FLAG };

const USER_UID = 'admin::user';

const MAX_TOTP_CODE_LENGTH = 8;

/** `core_store` key (admin scope) recording whether the feature was on at the last boot. */
const FEATURE_STATE_KEY = 'mfa-feature-state';

const RECOVERY_CODE_LENGTH = 10;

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

type TotpFactorRow = {
  id: Data.ID;
  userId: Data.ID;
  status: 'pending' | 'active';
  secret?: string | null;
  /** `biginteger` reads back as a string on some dialects. */
  lastUsedStep?: string | number | null;
  activatedAt?: string | Date | null;
};

const toDate = (value: string | Date | null | undefined): Date | null =>
  value ? new Date(value) : null;

/** `userId` columns are integers referencing `admin_users.id`. */
const userIdOf = (userId: Data.ID): number => Number(userId);

interface EncryptionLike {
  encrypt(value: string): string | null;
  decrypt(value: string): string | null;
}

interface AuthLike {
  validatePassword(password: string, hash: string): Promise<boolean>;
  hashPassword(password: string): Promise<string>;
}

export interface MfaServiceDeps {
  strapi: Core.Strapi;
  encryption: EncryptionLike;
  auth: AuthLike;
}

/** The two passkey registration functions are wrapped rather than re-exported, so their invariants
 * hold for any caller and not only `controllers/mfa.ts`. */
const createMfaService = ({ strapi, encryption, auth }: MfaServiceDeps) => {
  let cachedConfig: MfaConfig | null = null;

  const config = (): MfaConfig => {
    if (!cachedConfig) {
      cachedConfig = validateMfaConfig(
        strapi.config.get('admin.auth.mfa', MFA_DEFAULTS),
        strapi.log
      );
    }
    return cachedConfig;
  };

  /** Whether a secret could be stored at all. Without `ENCRYPTION_KEY` nobody can enrol, so
   * requiring a second factor would only start every user's clock towards a lock. */
  const canEncryptSecrets = (): boolean => {
    try {
      return encryption.encrypt('probe') !== null;
    } catch {
      return false;
    }
  };

  /** Enrolment data is left intact when off, so re-enabling restores the previous state. */
  const isEnabled = (): boolean =>
    strapi.features.future.isEnabled(FUTURE_FLAG) && config().enabled;

  const userQuery = () => strapi.db.query(USER_UID);
  const mfaQuery = createMfaQuery(strapi);
  const factorQuery = () => mfaQuery(FACTOR_UID);
  const stateQuery = () => mfaQuery(USER_STATE_UID);
  const roleRequirementQuery = () => mfaQuery(ROLE_REQUIREMENT_UID);

  const loadUser = async (userId: string) => {
    const user = await userQuery().findOne({ where: { id: userId } });
    if (!user) {
      throw new ValidationError('User not found');
    }
    return user;
  };

  /**
   * Whether the account has an active factor of any type, which is what makes `/login` answer with
   * a challenge. The stored state, not the policy: turning passkeys off must not quietly drop an
   * account whose only factor is a passkey to password-only logins. Whether a factor can be used
   * now is `hasUsableFactor`. False with the flag off, when the models do not exist.
   */
  const isEnrolled = async (userId: string): Promise<boolean> => {
    if (!isMfaFlagOn(strapi)) {
      return false;
    }
    const count = await factorQuery().count({
      where: { userId: userIdOf(userId), status: 'active' },
    });
    return count > 0;
  };

  const findTotp = (userId: string, status: 'pending' | 'active') =>
    factorQuery().findOne({
      where: { userId: userIdOf(userId), type: 'totp', status },
      orderBy: [{ id: 'desc' }],
    }) as Promise<TotpFactorRow | null>;

  const hasActiveTotp = async (userId: string): Promise<boolean> =>
    Boolean((await findTotp(userId, 'active'))?.secret);

  /** Whether a stored passkey would be offered and accepted now: the policy is on and the
   * deployment can run a ceremony. */
  const passkeysUsable = async (): Promise<boolean> =>
    (await readPasskeySettings(strapi)).enabled && passkeys.passkeysConfigured();

  /**
   * The users among `userIds` who hold a factor they can use now: an active authenticator app, or
   * an active passkey while passkeys are usable. One query for the whole set. This, not
   * `isEnrolled`, is what satisfies enforcement: an account whose only factor is a passkey the
   * organisation stopped accepting gets a grace period to set up an authenticator app.
   */
  const usableFactorUserIds = async (userIds: Data.ID[]): Promise<Set<string>> => {
    if (!isMfaFlagOn(strapi) || userIds.length === 0) {
      return new Set();
    }
    const types = (await passkeysUsable()) ? ['totp', 'passkey'] : ['totp'];
    const rows = (await factorQuery().findMany({
      where: { userId: { $in: userIds.map(userIdOf) }, status: 'active', type: { $in: types } },
      select: ['userId'],
    })) as Array<{ userId: Data.ID }>;
    return new Set(rows.map((row) => String(row.userId)));
  };

  const hasUsableFactor = async (userId: string): Promise<boolean> =>
    (await usableFactorUserIds([userId])).has(String(userId));

  const findState = (userId: string) =>
    stateQuery().findOne({
      where: { userId: userIdOf(userId) },
    }) as Promise<MfaUserStateRow | null>;

  /**
   * Whether the account is locked out for missing its enrolment deadline, decided as password login
   * decides it (`evaluateEnforcement`): a stored lock counts only while enforcement is on, the
   * account is still required and it has no usable factor. Read-only: it stamps and clears nothing.
   * An admin API token the account owns is refused while this holds. False without a query while
   * the feature is off (flag or kill switch), and a single query for an account with no lock.
   */
  const isLocked = async (userId: Data.ID): Promise<boolean> => {
    if (!isEnabled()) {
      return false;
    }
    const state = await findState(String(userId));
    if (!state?.lockedAt) {
      return false;
    }
    const enforcement = await readMfaEnforcement(strapi);
    if (enforcement.mode === 'off') {
      return false;
    }
    const row = (await userQuery().findOne({
      where: { id: userId },
      populate: ['roles'],
    })) as AdminUserRow | null;
    if (!row || !(await isMfaRequiredFor(row, enforcement))) {
      return false;
    }
    return !(await hasUsableFactor(String(userId)));
  };

  /**
   * The user's state row, created on first use. Two first uses can race: the loser's insert hits
   * the unique `user_id` and it reads the winner's row. Never called inside a transaction, where
   * that failed insert would abort the transaction on Postgres.
   */
  const ensureState = async (userId: string): Promise<MfaUserStateRow> => {
    const existing = await findState(userId);
    if (existing) {
      return existing;
    }
    try {
      return (await stateQuery().create({ data: { userId: userIdOf(userId) } })) as MfaUserStateRow;
    } catch (error) {
      const raced = await findState(userId);
      if (raced) {
        return raced;
      }
      throw error;
    }
  };

  /** The roles whose holders `optional` enforcement requires. */
  const readRequiredRoleIds = async (): Promise<Set<string>> => {
    const rows = (await roleRequirementQuery().findMany({ select: ['roleId'] })) as Array<{
      roleId: Data.ID;
    }>;
    return new Set(rows.map((row) => String(row.roleId)));
  };

  /** Memoised onto the row: `isMfaRequiredFor` can need roles twice in one call and both reads
   * must agree. */
  const loadRoles = async (user: AdminUserRow): Promise<Array<{ id: Data.ID }>> => {
    if (Array.isArray(user.roles)) {
      return user.roles;
    }
    const loaded = await userQuery().load(user, 'roles', { select: ['id'] });
    const roles = Array.isArray(loaded) ? loaded : [];
    user.roles = roles;
    return roles;
  };

  /** The EE SSO-locked role ids, or none when SSO is not licensed. Read once per decision batch:
   * `enforcementImpact` walks every user, and a store read each was an N+1 on `core_store`. */
  const readSsoLockedRoles = async (): Promise<Array<string | number>> => {
    if (!strapi.ee.features.isEnabled('sso')) {
      return [];
    }

    const adminStore = strapi.store({ type: 'core', name: 'admin' });
    const auth = (await adminStore.get({ key: 'auth' })) as
      { providers?: { ssoLockedRoles?: Array<string | number> } } | null | undefined;
    return auth?.providers?.ssoLockedRoles ?? [];
  };

  /** Mirrors `ee/server/src/utils/sso-lock.ts` (CE cannot import from `ee/`) **including its
   * uncoerced `lockedId === String(role.id)` comparison**: widening it would exempt from MFA a
   * password-holding user EE never actually locked out of local login. */
  const isExemptGiven = async (
    user: AdminUserRow,
    lockedRoles: Array<string | number>
  ): Promise<boolean> => {
    if (!user.password) {
      return true;
    }
    if (lockedRoles.length === 0) {
      return false;
    }

    const roles = await loadRoles(user);
    return lockedRoles.some((lockedId) => roles.some((role) => lockedId === String(role.id)));
  };

  /**
   * The roles whose every holder is exempt: the SSO-locked ones, matched as `isExemptGiven` does
   * (only a string id ever equals `String(role.id)`). The roles pages use it so they do not call a
   * role required when the users list, which reads `requiredForUsers`, says its users are not.
   */
  const exemptRoleIds = async (): Promise<string[]> =>
    (await readSsoLockedRoles()).filter((id): id is string => typeof id === 'string');

  const isExemptFromMfa = async (user: AdminUserRow): Promise<boolean> =>
    // No store read for a password-less account: it is exempt whatever SSO says.
    !user.password || isExemptGiven(user, await readSsoLockedRoles());

  const holdsRequiredRole = async (user: AdminUserRow, required: Set<string>) =>
    (await loadRoles(user)).some((role) => required.has(String(role.id)));

  const isMfaRequiredFor = async (
    user: AdminUserRow,
    enforcement?: MfaEnforcement
  ): Promise<boolean> => {
    if (!isEnabled()) {
      return false;
    }

    if (await isExemptFromMfa(user)) {
      return false;
    }

    const { mode } = enforcement ?? (await readMfaEnforcement(strapi));
    if (mode === 'off') {
      return false;
    }
    if (mode === 'required') {
      return true;
    }

    return holdsRequiredRole(user, await readRequiredRoleIds());
  };

  /**
   * `isMfaRequiredFor` for a page of users, with the enforcement settings, the required roles and
   * the SSO-locked roles read once rather than once per row. For the users list, which shows a
   * required account that has not started its grace period yet.
   */
  const requiredForUsers = async (users: AdminUserRow[]): Promise<boolean[]> => {
    if (!isEnabled() || users.length === 0) {
      return users.map(() => false);
    }

    const { mode } = await readMfaEnforcement(strapi);
    if (mode === 'off') {
      return users.map(() => false);
    }

    const lockedRoles = await readSsoLockedRoles();
    const required = mode === 'optional' ? await readRequiredRoleIds() : new Set<string>();
    return Promise.all(
      users.map(async (user) => {
        if (await isExemptGiven(user, lockedRoles)) {
          return false;
        }
        if (mode === 'required') {
          return true;
        }
        return holdsRequiredRole(user, required);
      })
    );
  };

  /**
   * The two-factor state of a page of users, in their order: two queries for the whole page. With
   * the flag off every account reads as having none.
   */
  const summariseUsers = async (userIds: Data.ID[]): Promise<MfaUserSummary[]> => {
    const empty = (): MfaUserSummary => ({
      enabledAt: null,
      graceUntil: null,
      lockedAt: null,
      factors: { totp: false, passkeys: 0 },
    });
    if (!isMfaFlagOn(strapi) || userIds.length === 0) {
      return userIds.map(empty);
    }

    const ids = userIds.map(userIdOf);
    const [factors, states] = await Promise.all([
      factorQuery().findMany({
        where: { userId: { $in: ids }, status: 'active' },
        select: ['userId', 'type', 'activatedAt', 'createdAt'],
      }) as Promise<
        Array<{
          userId: Data.ID;
          type: 'totp' | 'passkey';
          activatedAt?: Date | string | null;
          createdAt?: Date | string | null;
        }>
      >,
      stateQuery().findMany({
        where: { userId: { $in: ids } },
        select: ['userId', 'graceUntil', 'lockedAt'],
      }) as Promise<MfaUserStateRow[]>,
    ]);

    const enabledAt = new Map<string, Date>();
    const factorsOf = new Map<string, MfaUserSummary['factors']>();
    for (const factor of factors) {
      const at = toDate(factor.activatedAt ?? factor.createdAt);
      const key = String(factor.userId);
      const held = factorsOf.get(key) ?? { totp: false, passkeys: 0 };
      if (factor.type === 'totp') {
        held.totp = true;
      } else {
        held.passkeys += 1;
      }
      factorsOf.set(key, held);
      const earliest = enabledAt.get(key);
      if (at && (!earliest || at < earliest)) {
        enabledAt.set(key, at);
      }
    }
    const stateOf = new Map(states.map((state) => [String(state.userId), state]));

    return userIds.map((id) => {
      const state = stateOf.get(String(id));
      return {
        enabledAt: enabledAt.get(String(id)) ?? null,
        graceUntil: toDate(state?.graceUntil),
        lockedAt: toDate(state?.lockedAt),
        factors: factorsOf.get(String(id)) ?? { totp: false, passkeys: 0 },
      };
    });
  };

  const summariseUser = async (userId: Data.ID): Promise<MfaUserSummary> =>
    (await summariseUsers([userId]))[0];

  const DAY_MS = 24 * 60 * 60 * 1000;

  /**
   * How many active accounts a proposed enforcement would put on the clock, and how many of those
   * already hold a factor they can use (`hasUsableFactor`). Read before raising enforcement, so the administrator sees the blast
   * radius before the click rather than after it.
   *
   * Decided per user with the same rules `isMfaRequiredFor` applies -- an account with no local
   * password is exempt, and so is one holding an SSO-locked role -- but against the *proposed*
   * roles rather than the stored ones. Iterated in memory: admin user tables are small, and
   * exact parity with the enforcement path matters more than a clever query that could drift
   * from it. Inactive accounts cannot sign in at all, so they are nobody's problem here.
   *
   * Only the accounts this change adds are counted: an account the stored settings already
   * require was asked before and is not asked again. Counting everyone the proposal covers made
   * requiring a role with no users report the users of the roles already required.
   */
  const enforcementImpact = async (proposal: {
    mode: MfaEnforcementMode;
    requiredRoles: string[];
  }): Promise<{ affected: number; enrolled: number }> => {
    if (proposal.mode === 'off') {
      return { affected: 0, enrolled: 0 };
    }

    const { mode: currentMode } = await readMfaEnforcement(strapi);
    if (currentMode === 'required') {
      return { affected: 0, enrolled: 0 };
    }

    const users = (await userQuery().findMany({
      where: { isActive: true },
      select: ['id', 'password'],
      populate: { roles: { select: ['id'] } },
    })) as AdminUserRow[];

    const enrolledIds = await usableFactorUserIds(users.map((user) => user.id));

    const required = new Set(proposal.requiredRoles.map(String));
    const storedRequired = currentMode === 'optional' ? await readRequiredRoleIds() : new Set();
    const lockedRoles = await readSsoLockedRoles();
    let affected = 0;
    let enrolled = 0;

    for (const user of users) {
      if (await isExemptGiven(user, lockedRoles)) {
        continue;
      }
      const roles = Array.isArray(user.roles) ? user.roles : [];
      const subject =
        proposal.mode === 'required' || roles.some((role) => required.has(String(role.id)));
      const alreadyRequired = roles.some((role) => storedRequired.has(String(role.id)));
      if (!subject || alreadyRequired) {
        continue;
      }
      affected += 1;
      if (enrolledIds.has(String(user.id))) {
        enrolled += 1;
      }
    }

    return { affected, enrolled };
  };

  /** One conditional UPDATE each; read-then-write would let a refresh-path lock race an
   * administrator's unlock and silently win. */
  const stampGrace = async (userId: string, graceUntil: Date): Promise<boolean> => {
    await ensureState(userId);
    const { count } = await stateQuery().updateMany({
      where: { userId: userIdOf(userId), graceUntil: null, lockedAt: null },
      data: { graceUntil },
    });
    return count === 1;
  };

  /** The `$lte now` precondition fails the lock if anything rewrote `graceUntil` since the read. */
  const lockAccount = async (userId: string, now: Date): Promise<boolean> => {
    const { count } = await stateQuery().updateMany({
      where: { userId: userIdOf(userId), lockedAt: null, graceUntil: { $lte: now } },
      data: { lockedAt: now },
    });
    return count === 1;
  };

  /**
   * A role change can make an account newly required while it still carries a grace stamp from an
   * earlier requirement, whose clock kept running: it would be locked at its next session with no
   * warning. A stamp on an account that was *not* required before the change is stale by
   * definition -- its next session would have cleared it -- so it is cleared here. Locks stay.
   * `previous` is the row before the change, with its roles.
   */
  const clearGraceIfStale = async (previous: AdminUserRow): Promise<void> => {
    if (!isMfaFlagOn(strapi)) {
      return;
    }
    const state = await findState(String(previous.id));
    if (!state?.graceUntil || state.lockedAt) {
      return;
    }
    if (await isMfaRequiredFor(previous)) {
      return;
    }
    await stateQuery().updateMany({
      where: { userId: userIdOf(previous.id), lockedAt: null },
      data: { graceUntil: null },
    });
  };

  /**
   * Whether enforcement ran at the last boot, so the first boot after the future flag or
   * `admin.auth.mfa.enabled` was off can tell. Grace clocks kept running while it was off, so
   * without this a re-enable after more than `graceDays` locks every graced user at their next
   * session with no warning. The stamps are cleared instead, and each user's next session starts a
   * fresh window; locks stay. The settings-level `off` has the same treatment in `updateSettings`.
   *
   * No stored marker counts as "was off": that is the first boot of a version with the feature.
   */
  const syncFeatureState = async (): Promise<void> => {
    const store = strapi.store({ type: 'core', name: 'admin' });
    const stored = (await store.get({ key: FEATURE_STATE_KEY })) as
      { enabled?: unknown } | null | undefined;
    const enabled = isEnabled();

    // With the flag off, write only to record that a feature which was on is now off. An install
    // that never turned the flag on gets no write at all, as on a version without the feature.
    if (!isMfaFlagOn(strapi) && stored?.enabled !== true) {
      return;
    }

    if (enabled && stored?.enabled !== true) {
      await stateQuery().updateMany({
        where: { lockedAt: null, graceUntil: { $notNull: true } },
        data: { graceUntil: null },
      });
    }
    if (stored?.enabled !== enabled) {
      await store.set({ key: FEATURE_STATE_KEY, value: { enabled } });
    }
  };

  const clearEnforcementStamps = async (userId: string): Promise<void> => {
    await stateQuery().updateMany({
      where: { userId: userIdOf(userId) },
      data: { graceUntil: null, lockedAt: null },
    });
  };

  const invalidateAllSessions = async (userId: string): Promise<void> => {
    if (strapi.sessionManager?.hasOrigin('admin')) {
      await strapi.sessionManager('admin').invalidateRefreshToken(userId);
      return;
    }
    // User id only, never anything session- or token-shaped.
    strapi.log.warn(
      `Admin session origin is not registered; sessions for admin user ${userId} were not invalidated on lock.`
    );
  };

  /** Reloads the row itself, so callers may pass a partial user. `retried` bounds the single re-read
   * taken when a conditional update finds its precondition gone. */
  const evaluateEnforcement = async (
    user: { id: Data.ID },
    retried: boolean
  ): Promise<EnforceOutcome> => {
    if (!isEnabled()) {
      return { outcome: 'none' };
    }

    const row = (await userQuery().findOne({
      where: { id: user.id },
      populate: ['roles'],
    })) as AdminUserRow | null;
    if (!row) {
      return { outcome: 'refused' };
    }
    const userId = String(row.id);

    const enforcement = await readMfaEnforcement(strapi);
    if (enforcement.mode === 'off') {
      return { outcome: 'none' };
    }

    const state = await findState(userId);

    if (!(await isMfaRequiredFor(row, enforcement))) {
      if (state?.graceUntil || state?.lockedAt) {
        await clearEnforcementStamps(userId);
      }
      return { outcome: 'none' };
    }

    // A usable factor, not merely a stored one: a passkey the organisation no longer accepts does
    // not satisfy the requirement, so its holder gets a grace period to set up an authenticator app
    if (await hasUsableFactor(userId)) {
      return { outcome: 'none' };
    }

    if (state?.lockedAt) {
      return { outcome: 'refused' };
    }

    const now = new Date();

    if (!state?.graceUntil) {
      const graceUntil = new Date(now.getTime() + enforcement.graceDays * DAY_MS);
      if (await stampGrace(userId, graceUntil)) {
        await recordEvent(userId, 'grace_started', { graceUntil: graceUntil.toISOString() });
        return { outcome: 'grace', graceUntil };
      }
      // Lost a race with another first session (or an unlock). The row now says what to do.
      if (retried) {
        strapi.log.warn(
          `Two-factor enforcement could not stamp or lock admin user ${userId} after a retry; refusing the session.`
        );
        return { outcome: 'refused' };
      }
      return evaluateEnforcement(user, true);
    }

    const graceUntil = new Date(state.graceUntil);
    if (graceUntil > now) {
      return { outcome: 'grace', graceUntil };
    }

    if (await lockAccount(userId, now)) {
      // Sessions first: a failing event write must never leave a live session past the lock.
      await invalidateAllSessions(userId);
      await recordEvent(userId, 'locked', { graceUntil: graceUntil.toISOString() });
      notify(userId, 'locked');
      return { outcome: 'refused' };
    }

    // Precondition gone: an unlock landed between the read and the lock. Re-read once.
    if (retried) {
      strapi.log.warn(
        `Two-factor enforcement could not stamp or lock admin user ${userId} after a retry; refusing the session.`
      );
      return { outcome: 'refused' };
    }
    return evaluateEnforcement(user, true);
  };

  const enforce = (user: { id: Data.ID }): Promise<EnforceOutcome> =>
    evaluateEnforcement(user, false);

  /** No grace is stamped here: the user's next session starts a fresh window, so an unlock while
   * they are away cannot re-lock them unseen. */
  const unlock = async (
    userId: string,
    actor: { byUserId?: string; via?: 'cli' }
  ): Promise<boolean> => {
    const { count } = await stateQuery().updateMany({
      where: { userId: userIdOf(userId), lockedAt: { $notNull: true } },
      data: { lockedAt: null, graceUntil: null },
    });
    if (count !== 1) {
      return false;
    }

    await recordEvent(userId, 'unlocked', {
      ...(actor.byUserId ? { byUserId: actor.byUserId } : {}),
      ...(actor.via ? { via: actor.via } : {}),
    });
    notify(userId, 'unlocked', actor.byUserId ? { byUserId: actor.byUserId } : {});
    return true;
  };

  /**
   * Everything this feature stored about a user, for when the user itself is deleted. The foreign
   * keys cascade the same rows; this keeps the delete independent of whether the database enforces
   * them. With the flag off there is nothing to purge: the models do not exist, and the cascade
   * and the boot reconcile cover what a deleted user leaves behind.
   */
  const purgeUser = async (userId: string): Promise<void> => {
    if (!isMfaFlagOn(strapi)) {
      return;
    }
    const where = { userId: userIdOf(userId) };
    await strapi.db.transaction(async () => {
      await recoveryQuery().deleteMany({ where });
      await challengeQuery().deleteMany({ where });
      await mfaQuery(STEP_UP_UID).deleteMany({ where });
      await trustedDevices.clearTrustedDevices(userId);
      await factorQuery().deleteMany({ where });
      await stateQuery().deleteMany({ where });
      await eventQuery().deleteMany({ where });
    });
  };

  /**
   * The only operation that lowers someone's protection without their consent, hence the session
   * eviction: a reset prompted by a suspected compromise must not leave the attacker signed in.
   * One transaction: the sessions go before the factors, and a failure anywhere (the eviction or
   * the event write) leaves the factors where they were.
   */
  const resetUser = async (
    userId: string,
    actor: { byUserId?: string; via?: 'cli' } = {}
  ): Promise<void> => {
    await strapi.db.transaction(async () => {
      await invalidateAllSessions(userId);
      await removeEveryFactor(userId);
      await recordEvent(userId, 'reset', {
        ...(actor.byUserId ? { byUserId: actor.byUserId } : {}),
        ...(actor.via ? { via: actor.via } : {}),
      });
    });

    // Not awaited, so the HTTP response never waits on the mail provider. The CLI waits for it
    // through `settlePendingNotices` before it exits.
    notify(userId, 'reset', actor.byUserId ? { byUserId: actor.byUserId } : {});
  };

  /** Both calls must sit inside the guard: `encryption.decrypt` and `base32Decode` throw rather than
   * returning null, so a malformed stored value otherwise becomes an unhandled 500. */
  const readSecret = (userId: string, ciphertext: string | null | undefined): Buffer => {
    if (!ciphertext) {
      throw new ValidationError('Two-factor authentication is not set up for this account');
    }

    let secret: Buffer | null = null;
    try {
      const decrypted = encryption.decrypt(ciphertext);
      if (decrypted) {
        secret = base32Decode(decrypted);
      }
    } catch {
      secret = null;
    }

    if (!secret) {
      // The operator gets the diagnosis; the user gets what they can do about it. A Cloud customer
      // has no shell to run a CLI command in, and backticks render literally in the panel.
      strapi.log.error(
        `The two-factor secret of admin user ${userId} could not be decrypted. This usually means the admin encryption key changed. Recover the account with \`strapi admin:reset-user-mfa\`, or have the user log in with a recovery code.`
      );
      throw new ApplicationError(
        'Your two-factor secret could not be read. Use a recovery code to log in, or ask an administrator to reset two-factor authentication for your account.',
        { code: MFA_ERROR_CODES.SECRET_UNREADABLE }
      );
    }

    return secret;
  };

  /** `bcryptjs.compare(pw, null)` *rejects* rather than returning false, so without the first guard
   * an SSO-only administrator gets a 500 instead of a clean refusal. The step-up offers the password
   * only to an account that has one; the guard stays for any other caller. */
  const assertPassword = async (
    user: { password?: string | null },
    password: string
  ): Promise<void> => {
    if (!user.password) {
      throw new ValidationError(
        'Your account has no local password, so it cannot manage two-factor authentication. Ask an administrator who signs in with a password.',
        { code: MFA_ERROR_CODES.NO_LOCAL_PASSWORD }
      );
    }
    if (!(await auth.validatePassword(password, user.password))) {
      throw new ValidationError('Invalid credentials');
    }
  };

  /**
   * What an enrolment cannot do without, checked before the controller spends the step-up: an
   * account with no local password signs in through its identity provider, which owns its second
   * factor, and a secret cannot be stored without the encryption key.
   */
  const assertEnrolmentPossible = async (userId: string): Promise<void> => {
    const user = await loadUser(userId);
    if (!user.password) {
      throw new ValidationError(
        'Your account has no local password, so it cannot set up two-factor authentication. Your identity provider handles it.',
        { code: MFA_ERROR_CODES.NO_LOCAL_PASSWORD }
      );
    }
    if (!canEncryptSecrets()) {
      throw new ApplicationError(
        'Cannot enable two-factor authentication because the admin encryption key is not configured. Set ENCRYPTION_KEY and restart.'
      );
    }
  };

  /**
   * Stores a pending secret. The caller has spent a step-up for `mfa.enrol`, and the step-up method
   * matrix is what makes that enough: an account with a factor (replacing its authenticator, or
   * adding one beside a passkey) proved a second factor, an account with none proved its password.
   */
  const beginEnrolment = async (userId: string) => {
    const user = await loadUser(userId);

    const secret = generateTotpSecret();
    const encoded = base32Encode(secret);
    const encrypted = encryption.encrypt(encoded);

    if (!encrypted) {
      throw new ApplicationError(
        'Cannot enable two-factor authentication because the admin encryption key is not configured. Set ENCRYPTION_KEY and restart.'
      );
    }

    // Pending, never active: the next attempt replaces it, so an abandoned flow needs no cleanup.
    await strapi.db.transaction(async () => {
      await factorQuery().deleteMany({
        where: { userId: userIdOf(userId), type: 'totp', status: 'pending' },
      });
      await factorQuery().create({
        data: { userId: userIdOf(userId), type: 'totp', status: 'pending', secret: encrypted },
      });
    });

    return {
      secret: encoded,
      otpauthUri: buildOtpauthUri({
        secret,
        label: user.email,
        issuer: config().issuer ?? strapi.config.get('info.name', 'Strapi'),
        digits: config().digits,
        step: config().step,
      }),
    };
  };

  const verifyTotpForUser = async (userId: string, code: string) => {
    const factor = await findTotp(userId, 'active');
    const secret = readSecret(userId, factor?.secret);
    const { digits, step, window } = config();

    return verifyTotp({ secret, code, digits, step, window });
  };

  /** The replay guard: one conditional UPDATE whose affected-row count is the decision, so two
   * concurrent requests carrying the same code cannot both succeed. */
  const consumeTotpStep = async (userId: string, step: number): Promise<boolean> => {
    // A single watermark, not a set of spent steps: with `window.back` set, a legitimate code for
    // an earlier step is refused once a later one has been spent.
    const { count } = await factorQuery().updateMany({
      where: {
        userId: userIdOf(userId),
        type: 'totp',
        status: 'active',
        $or: [{ lastUsedStep: null }, { lastUsedStep: { $lt: step } }],
      },
      data: { lastUsedStep: step },
    });

    return count === 1;
  };

  const completeEnrolment = async (userId: string, code: string) => {
    // Charged at the account tier like every other code check, so the bound on guesses against
    // this account does not depend on how the route limiter happens to key the request. A `setup`
    // attempt writes no event row: a typo while scanning the QR code is not a security event.
    const attempt = await reserveAttempt(userId, 'setup');
    if (!attempt) {
      throw new RateLimitError();
    }
    try {
      return await promotePendingSecret(userId, code, attempt);
    } finally {
      await attempt.settle();
    }
  };

  const promotePendingSecret = async (
    userId: string,
    code: string,
    attempt: AttemptReservation
  ) => {
    const pendingRow = await findTotp(userId, 'pending');
    if (!pendingRow?.secret) {
      throw new ValidationError('No enrolment in progress', { code: MFA_ERROR_CODES.NO_ENROLMENT });
    }

    const pending = readSecret(userId, pendingRow.secret);
    const { digits, step, window } = config();
    const result = verifyTotp({
      secret: pending,
      code: code.replace(/\s+/g, ''),
      digits,
      step,
      window,
    });
    if (!result.valid) {
      attempt.spend();
      throw new ValidationError('Invalid code', { code: MFA_ERROR_CODES.INVALID_CODE });
    }

    // Steps are wall-clock indices shared by both secrets, so the replay guard carries over: the
    // pending row takes the active one's watermark, and a code spent on either is refused on the
    // other. Conditional, like `consumeTotpStep`, so the same code cannot confirm twice.
    const active = await findTotp(userId, 'active');
    const activeStep = active?.lastUsedStep == null ? null : Number(active.lastUsedStep);
    if (activeStep !== null && activeStep >= result.step) {
      attempt.spend();
      throw new ValidationError('Invalid code', { code: MFA_ERROR_CODES.INVALID_CODE });
    }
    const { count: stepped } = await factorQuery().updateMany({
      where: {
        id: pendingRow.id,
        status: 'pending',
        $or: [{ lastUsedStep: null }, { lastUsedStep: { $lt: result.step } }],
      },
      data: { lastUsedStep: result.step },
    });
    if (stepped !== 1) {
      attempt.spend();
      throw new ValidationError('Invalid code', { code: MFA_ERROR_CODES.INVALID_CODE });
    }

    const replaced = Boolean(active?.secret);
    // Read before the activation below: a first factor is what an earlier enrolment's leftovers
    // must not survive. Adding an authenticator app beside a passkey is not a first factor.
    const firstFactor = !replaced && !(await isEnrolled(userId));

    // `storeRecoveryCodes` deletes the existing set first, so committing it alone would rotate a
    // replacing user's codes to values the errored response never returned. The pending row is
    // matched by id and status, so a `disable` racing in between is not silently undone. The codes
    // are hashed before the transaction opens, for the reason `hashRecoveryCodes` gives.
    const { codes, rows } = await hashRecoveryCodes(userId);

    const recoveryCodes = await strapi.db.transaction(async () => {
      await storeRecoveryCodes(userId, rows);

      const { count } = await factorQuery().updateMany({
        where: { id: pendingRow.id, status: 'pending' },
        data: {
          status: 'active',
          // A replacement keeps the date 2FA was first turned on
          activatedAt: replaced ? (active?.activatedAt ?? new Date()) : new Date(),
        },
      });

      if (count !== 1) {
        throw new ValidationError('No enrolment in progress', {
          code: MFA_ERROR_CODES.NO_ENROLMENT,
        });
      }

      // At most one active TOTP: the retired authenticator, and any pending row left by a racing
      // enrolment, go now
      await factorQuery().deleteMany({
        where: { userId: userIdOf(userId), type: 'totp', id: { $ne: pendingRow.id } },
      });

      // Enrolling satisfies any enforcement requirement. Clearing the lock is defensive: it cannot
      // be set on an account holding a session.
      await clearEnforcementStamps(userId);

      // The trusts on file were granted against the authenticator just retired. On a first
      // enrolment there should be none, nor any passkey or challenge: anything found belongs to an
      // earlier enrolment and must not be honoured against this one. A replacement, or an app added
      // beside a passkey, keeps the passkeys: they are separate factors the user still holds.
      // Recovery codes need nothing here: `storeRecoveryCodes` above replaced the whole set.
      if (replaced || firstFactor) {
        await trustedDevices.clearTrustedDevices(userId);
      }
      if (firstFactor) {
        await passkeys.clearPasskeys(userId);
        await challengeQuery().deleteMany({ where: { userId: userIdOf(userId) } });
      }

      return codes;
    });

    return { recoveryCodes, replaced };
  };

  // --- Recovery codes ---------------------------------------------------

  const recoveryQuery = () => mfaQuery(RECOVERY_CODE_UID);

  /** bcrypt-hashed rather than encrypted, so a rotated `ENCRYPTION_KEY` cannot take the escape hatch
   * with it -- rotation is the exact moment a user needs these (ASVS 6.5.2). Hashed apart from the
   * write so a caller holding a transaction can do this first: ten bcrypt rounds inside one would
   * hold it open, and on SQLite that blocks every other write. */
  const hashRecoveryCodes = async (userId: string) => {
    const codes = generateRecoveryCodes(config().recoveryCodeCount);
    const rows = await Promise.all(
      codes.map(async (code) => ({
        userId: userIdOf(userId),
        codeHash: await auth.hashPassword(code),
        usedAt: null,
      }))
    );
    return { codes, rows };
  };

  const storeRecoveryCodes = async (
    userId: string,
    rows: Array<{ userId: number; codeHash: string; usedAt: null }>
  ): Promise<void> => {
    // One transaction: a `createMany` failure after the delete commits would leave the account
    // with zero recovery codes and no way to get any.
    await strapi.db.transaction(async () => {
      await recoveryQuery().deleteMany({ where: { userId: userIdOf(userId) } });

      // `recoveryCodeCount: 0` is valid config. Rather than trust every query engine to no-op on
      // an empty `createMany`, skip it.
      if (rows.length > 0) {
        await recoveryQuery().createMany({ data: rows });
      }

      // A fresh, unacknowledged marker every time, so `areCodesAcknowledged` never reports a stale
      // acknowledgement of codes already replaced.
      await recordEvent(userId, 'recovery_codes_issued');
    });
  };

  const issueRecoveryCodes = async (userId: string): Promise<string[]> => {
    const { codes, rows } = await hashRecoveryCodes(userId);
    await storeRecoveryCodes(userId, rows);
    return codes;
  };

  const countUnusedRecoveryCodes = (userId: string): Promise<number> =>
    recoveryQuery().count({ where: { userId: userIdOf(userId), usedAt: null } });

  /** Verification is separated from the consume, which is `consumeTotpStep`'s conditional UPDATE. */
  const consumeRecoveryCode = async (userId: string, code: string): Promise<boolean> => {
    const normalised = normaliseRecoveryCode(code);
    if (!normalised) {
      return false;
    }

    const candidates = await recoveryQuery().findMany({
      where: { userId: userIdOf(userId), usedAt: null },
    });

    for (const candidate of candidates) {
      // Sequential: no reason to burn every bcrypt comparison once one matches.
      const matches = await auth.validatePassword(normalised, candidate.codeHash);
      if (!matches) {
        continue;
      }

      // Conditional update: whoever flips usedAt from null wins, so a code cannot be spent twice
      // by two concurrent requests.
      const { count } = await recoveryQuery().updateMany({
        where: { id: candidate.id, usedAt: null },
        data: { usedAt: new Date() },
      });

      return count === 1;
    }

    return false;
  };

  // --- Challenge lifecycle and two-tier rate limiting -------------------
  // Two tiers because either alone is a bypass: the per-challenge cap is exact, and the per-account
  // one stops an attacker with a valid password minting a fresh challenge after every few guesses
  // (NIST SP 800-63B). Expiry is enforced lazily on read, so a sweep that never runs cannot make a
  // stale challenge usable.

  const challengeQuery = () => mfaQuery(CHALLENGE_UID);
  const eventQuery = () => mfaQuery(EVENT_UID);

  /**
   * The physical column of an attempt counter, for the statements the query engine cannot express
   * as `updateMany`: an increment and a decrement. The challenge's `attempts` by default, or the
   * account's `failedAttempts`. A migration problem must surface as an error, not as an UPDATE
   * that affects nothing and so reads as "cap already reached".
   */
  const attemptsColumnName = (
    uid: typeof CHALLENGE_UID | typeof USER_STATE_UID = CHALLENGE_UID,
    attribute: 'attempts' | 'failedAttempts' = 'attempts'
  ) => {
    const metadata = strapi.db.metadata.get(uid);
    const attemptsColumn = (metadata.attributes[attribute] as { columnName?: string } | undefined)
      ?.columnName;

    if (!attemptsColumn) {
      throw new Error(`Could not resolve the physical column name for ${uid}.${attribute}`);
    }

    return attemptsColumn;
  };

  /** Events a request recorded before it had a session, keyed by that request: a login writes them,
   * then `claimRequestEvents` hands them to the login family the login issues. */
  const pendingRequestEvents = new WeakMap<object, Data.ID[]>();

  const currentRequest = () =>
    strapi.requestContext?.get?.() as { state?: { session?: { id?: string } } } | undefined;

  /**
   * The login family behind a session id (see `buildAdminSessionMetadata`). Events are owned by a
   * family, not a session: every refresh mints a new `sessionId`, so an event keyed on the session
   * that caused it stopped being recognised as its own after the first refresh.
   */
  const sessionFamily = async (sessionId?: string): Promise<AdminSessionFamily | null> => {
    if (!sessionId) {
      return null;
    }
    if (!strapi.sessionManager?.hasOrigin('admin')) {
      return null;
    }
    const row = await strapi.sessionManager('admin').findSession(sessionId);
    return row ? sessionFamilyOf(row) : null;
  };

  /** Read once per request: `recordEvent` can run several times in one. */
  const requestFamilies = new WeakMap<
    object,
    { sessionId: string; family: Promise<AdminSessionFamily | null> }
  >();
  const currentFamilyId = async (): Promise<string | null> => {
    const request = currentRequest();
    const sessionId = request?.state?.session?.id;
    if (!request || !sessionId) {
      return null;
    }
    let cached = requestFamilies.get(request);
    if (cached?.sessionId !== sessionId) {
      cached = { sessionId, family: sessionFamily(sessionId) };
      requestFamilies.set(request, cached);
    }
    const { family } = cached;
    // A session row gone mid-request still names *a* session: keep it rather than drop ownership.
    return (await family)?.familyId ?? sessionId;
  };

  /** Metadata is neutral context only: these rows are readable wherever admin data is. The
   * `familyId` column holds the login family whose request caused the event, so that family is
   * not notified of its own actions. */
  const recordEvent = async (
    userId: string,
    type: MfaEventType,
    metadata: MfaEventMetadata = {},
    { seen = false }: { seen?: boolean } = {}
  ): Promise<Data.ID | undefined> => {
    const request = currentRequest();
    const familyId = await currentFamilyId();
    const row = await eventQuery().create({
      data: {
        userId: userIdOf(userId),
        type,
        metadata,
        seenAt: seen ? new Date() : null,
        familyId,
      },
    });
    if (request && !familyId && row?.id !== undefined) {
      pendingRequestEvents.set(request, [...(pendingRequestEvents.get(request) ?? []), row.id]);
    }

    // The prune is housekeeping against a soft cap, and it must never cost the caller its write.
    // Inside an ambient transaction it cannot be made safe by catching: on Postgres and MySQL a
    // failed statement aborts the whole transaction, so the catch below would return normally
    // while every later statement -- and the commit -- fails. `recordEvent` runs inside three
    // transactions (`issueRecoveryCodes`, `trustDevice`, `registerPasskey`), and the first is
    // itself nested in `completeEnrolment`'s, so the blast radius is an entire enrolment.
    //
    // So: skip it there and let the next untransacted event for this user do it. Rows past the cap
    // live a little longer; nothing reads them by position. SQLite would survive the catch, but
    // one behaviour on every dialect is worth more than pruning a few events sooner on one.
    if (strapi.db.inTransaction()) {
      return row?.id;
    }

    try {
      await pruneEvents(userId);
    } catch (error) {
      strapi.log.error('Failed to prune admin::mfa-event rows', error);
    }
    return row?.id;
  };

  /**
   * Derived so it cannot drift from the row types. The exclusions are rows `recordEvent` alone
   * serves: emailing every recovery-code use would tell an attacker who has already stolen one that
   * the account holder is about to find out. `recovery_codes_regenerated` is a notice, so it is
   * announced on the hub (and audited) but, like a passkey being added, not emailed.
   */
  type MfaChangeNotice =
    | Exclude<MfaEventType, 'recovery_code_used' | 'recovery_codes_issued' | 'grace_started'>
    | MfaAuditOnlyNotice;

  /** Written out rather than derived, so a new hub-only notice cannot start demanding an email
   * phrase. */
  type EmailedNotice =
    'enabled' | 'disabled' | 'reset' | 'authenticator_replaced' | 'authenticator_removed';

  const EMAILED_NOTICES: ReadonlySet<MfaChangeNotice> = new Set<EmailedNotice>([
    'enabled',
    'disabled',
    'reset',
    'authenticator_replaced',
    'authenticator_removed',
  ]);

  const isEmailedNotice = (type: MfaChangeNotice): type is EmailedNotice =>
    EMAILED_NOTICES.has(type);

  /** Keyed on `EmailedNotice`, so the typecheck holds it exhaustive. */
  const CHANGE_NOTICE_TEXT: Record<EmailedNotice, string> = {
    enabled: 'enabled',
    disabled: 'disabled',
    reset: 'reset',
    authenticator_replaced: 'moved to a new authenticator app',
    authenticator_removed: 'changed to passkeys only',
  };

  /**
   * Notices a request path started and did not wait for. `settlePendingNotices`, called from the
   * admin destroy hook, waits for them so they do not outlive the container they log through.
   */
  const pendingNotices = new Set<Promise<unknown>>();

  const trackNotice = <T>(promise: Promise<T>): Promise<T> => {
    pendingNotices.add(promise);
    const forget = () => {
      pendingNotices.delete(promise);
    };
    promise.then(forget, forget);
    return promise;
  };

  /**
   * A notice can settle while Strapi is shutting down, when resolving the logger itself throws.
   * Logging a notice failure must never turn into an unhandled rejection of its own.
   */
  const logNoticeError = (message: string, meta: unknown) => {
    try {
      strapi.log.error(message, meta);
    } catch {
      // The logger is gone; there is nowhere left to report this.
    }
  };

  /**
   * Fire and forget, as `forgotPassword` is: many self-hosted instances configure no provider, so
   * email cannot be a hard dependency of a security control.
   *
   * The hub event fires for every notice type and is how EE audit logging observes them. Email goes
   * only to `EmailedNotice` -- mailing every wrong code would let anyone who knows the password
   * flood the account holder's inbox.
   *
   * The returned promise never rejects. The hub emit
   * is detached rather than part of it: `eventHub.emit` awaits every subscriber, and with EE audit
   * logging on that means a `findOne` and an insert, either of which can throw. Its failures are
   * logged, not propagated. Request paths use `notify` instead, which does not return the promise.
   * Both halves are tracked in `pendingNotices` so shutdown can wait for them.
   */
  const sendNotice = (
    userId: string,
    type: MfaChangeNotice,
    extra: { byUserId?: string; count?: number } = {}
  ): Promise<void> => {
    const event = `admin.mfa.${type.replaceAll('_', '.')}`;
    trackNotice(
      strapi.eventHub.emit(event, { userId, ...extra }).catch((error) => {
        logNoticeError(`An event listener failed while handling ${event}`, { error });
      })
    );

    if (!isEmailedNotice(type)) {
      return Promise.resolve();
    }

    const change = CHANGE_NOTICE_TEXT[type];

    return trackNotice(
      (async () => {
        try {
          const user = await userQuery().findOne({
            where: { id: userId },
            select: ['email', 'firstname'],
          });
          if (!user?.email) return;

          await strapi
            .plugin('email')
            .service('email')
            .sendTemplatedEmail(
              {
                to: user.email,
                from: strapi.config.get('admin.forgotPassword.from'),
                replyTo: strapi.config.get('admin.forgotPassword.replyTo'),
              },
              strapi.config.get('admin.auth.mfa.emailTemplate', mfaChangedTemplate),
              {
                user: { email: user.email, firstname: user.firstname },
                change,
                changedAt: new Date().toISOString(),
              }
            );
        } catch (error) {
          logNoticeError('Failed to send the two-factor change notification', error);
        }
      })()
    );
  };

  /**
   * `sendNotice` for request paths: an email send must not sit on the request's critical path, so
   * nothing here is awaited. `sendNotice` already never rejects; the `.catch` keeps it that way
   * should that ever change, rather than turning into an unhandled rejection.
   */
  const notify = (
    userId: string,
    type: MfaChangeNotice,
    extra: { byUserId?: string; count?: number } = {}
  ): void => {
    sendNotice(userId, type, extra).catch((error) => {
      logNoticeError('Failed to send the two-factor change notification', error);
    });
  };

  /**
   * Waits for every notice still in flight, for the admin destroy hook. Bounded, so a provider that
   * never answers cannot hold shutdown open. Loops because a settling notice can start another.
   */
  const settlePendingNotices = async ({ timeoutMs = 5000 }: { timeoutMs?: number } = {}) => {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref?.();
    });

    try {
      while (pendingNotices.size > 0) {
        const outcome = await Promise.race([
          Promise.allSettled(Array.from(pendingNotices)),
          timedOut,
        ]);
        if (outcome === 'timeout') return;
      }
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Caps the `admin::mfa-event` rows one account can accumulate. Two exemptions, at any age:
   *  - the *newest* `recovery_codes_issued` row, the only marker `areCodesAcknowledged` reads.
   *    Exempting every marker instead would let a repeatedly regenerating account grow forever.
   * The attempt counter is a column on the state row, not these rows, so pruning a
   * `challenge_failed` notice never lets an attacker outlast the throttle.
   */
  const pruneEvents = async (userId: string): Promise<void> => {
    const total = await eventQuery().count({ where: { userId: userIdOf(userId) } });
    if (total <= MAX_EVENTS_PER_USER) {
      return;
    }

    const [cutoff] = await eventQuery().findMany({
      where: { userId: userIdOf(userId) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      offset: MAX_EVENTS_PER_USER - 1,
      limit: 1,
    });

    if (!cutoff) {
      return;
    }

    // The newest marker is the only one `areCodesAcknowledged` reads, so the only one worth keeping.
    const newestMarker = await eventQuery().findOne({
      where: { userId: userIdOf(userId), type: 'recovery_codes_issued' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    await eventQuery().deleteMany({
      where: {
        userId: userIdOf(userId),
        createdAt: { $lt: new Date(cutoff.createdAt) },
        ...(newestMarker
          ? {
              $or: [{ type: { $ne: 'recovery_codes_issued' } }, { id: { $ne: newestMarker.id } }],
            }
          : { type: { $ne: 'recovery_codes_issued' } }),
      },
    });
  };

  // --- Trusted devices ------------------------------------------
  // `settings` is injected rather than imported inside the module, so its tests can hand it any
  // policy without a store double.
  const trustedDevices = createTrustedDevices({
    strapi,
    settings: () => readTrustedDeviceSettings(strapi),
    recordEvent,
    notify,
  });

  /** Only `acknowledgeCodes` may ever clear the marker, even if a caller passes its id in `ids`. */
  const NOT_ACKNOWLEDGEMENT_MARKER = {
    $notIn: ['recovery_codes_issued'] as const,
  };

  /** Matches every event except the ones login family `familyId` caused. Spelled with the null
   * branch because SQL's `<>` never matches a NULL column. */
  const notFromFamily = (familyId?: string) =>
    familyId ? { $or: [{ familyId: null }, { familyId: { $ne: familyId } }] } : {};

  /** Called once a login has issued its session: the events it recorded on the way (a recovery
   * code, a device trusted) were caused by that login's family. */
  const claimRequestEvents = async (familyId: string): Promise<void> => {
    // Reached on every admin login: with the flag off, nothing may touch a two-factor model
    if (!isMfaFlagOn(strapi)) {
      return;
    }
    const request = currentRequest();
    const ids = request ? pendingRequestEvents.get(request) : undefined;
    if (!request || !ids?.length) {
      return;
    }
    pendingRequestEvents.delete(request);
    await eventQuery().updateMany({
      where: { id: { $in: ids }, familyId: null },
      data: { familyId },
    });
  };

  /** `currentSessionId` leaves out what the caller's own login did: it already knows. */
  const unseenEvents = async (
    userId: string,
    currentSessionId?: string
  ): Promise<MfaEventNotice[]> => {
    const family = await sessionFamily(currentSessionId);
    const rows = await eventQuery().findMany({
      where: {
        userId: userIdOf(userId),
        seenAt: null,
        type: NOT_ACKNOWLEDGEMENT_MARKER,
        ...notFromFamily(family?.familyId ?? currentSessionId),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    return rows.map((row) => ({
      id: row.id,
      type: row.type,
      metadata: row.metadata ?? {},
      createdAt: new Date(row.createdAt).toISOString(),
      seenAt: row.seenAt ? new Date(row.seenAt).toISOString() : null,
    }));
  };

  /**
   * The newest events on the account for the profile's "Recent security events", seen or not, and
   * *including* the caller's own login's: the profile is the account's history, so a recovery-code
   * login or a passkey added from this very session belongs there even though the notices feed
   * (`unseenEvents`) rightly leaves them out.
   *
   * `isNew` is `unseenEvents`' own rule (unseen, and not caused by this login), so the "New" badge
   * matches the security notice. `canMarkSeen` is `markEventsSeen`'s rule: it is also false for
   * events from before this login began while an older login is live, which this login may not
   * clear. The profile offers "Mark all as seen" only while some row can actually be cleared.
   */
  const recentEvents = async (
    userId: string,
    currentSessionId?: string
  ): Promise<MfaRecentEvent[]> => {
    const family = await sessionFamily(currentSessionId);
    const ownFamily = family?.familyId ?? currentSessionId;
    const rows = await eventQuery().findMany({
      where: { userId: userIdOf(userId), type: NOT_ACKNOWLEDGEMENT_MARKER },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      limit: RECENT_EVENTS_LIMIT,
    });

    const isNewRow = (row: (typeof rows)[number]) =>
      !row.seenAt && !(ownFamily && row.familyId === ownFamily);
    // Read once, and only when it can matter: the session list is not free.
    const olderLive =
      family && rows.some(isNewRow) ? await hasOlderLiveFamily(userId, family) : false;

    return rows.map((row) => {
      const isNew = isNewRow(row);
      const createdAt = new Date(row.createdAt);
      return {
        id: row.id,
        type: row.type,
        metadata: row.metadata ?? {},
        createdAt: createdAt.toISOString(),
        seenAt: row.seenAt ? new Date(row.seenAt).toISOString() : null,
        isNew,
        canMarkSeen: isNew && (!olderLive || !family || createdAt >= new Date(family.startedAt)),
      };
    });
  };

  /**
   * Whether another live login of this user began before `family`. When one did, `family` is not
   * the only witness of what happened before it began, so it must not clear those notices: an
   * attacker who signs in beside the holder would otherwise dismiss the evidence of their own
   * arrival before the holder's session ever showed it. With no older login, nobody else could
   * have seen them, and this one must be able to dismiss them or they never go away.
   */
  const hasOlderLiveFamily = async (userId: string, family: AdminSessionFamily) => {
    if (!strapi.sessionManager?.hasOrigin('admin')) {
      return true;
    }
    const sessions = await strapi.sessionManager('admin').listSessions(String(userId));
    return sessions.some((session) => {
      const other = sessionFamilyOf(session);
      return other.familyId !== family.familyId && other.startedAt < family.startedAt;
    });
  };

  /**
   * `userId` is always in the `where` and `ids` only narrows further, so a foreign id can never
   * reach another user's row. An *absent* `ids` marks everything; an *empty* array marks nothing.
   *
   * A login never clears its own family's events (the other logins still need them) and, while an
   * older login is live, never clears events from before it began (see `hasOlderLiveFamily`).
   */
  const markEventsSeen = async (
    userId: string,
    ids?: Data.ID[],
    currentSessionId?: string
  ): Promise<void> => {
    const family = await sessionFamily(currentSessionId);
    const where: Record<string, unknown> = {
      userId: userIdOf(userId),
      type: NOT_ACKNOWLEDGEMENT_MARKER,
      ...notFromFamily(family?.familyId ?? currentSessionId),
    };
    if (ids) {
      where.id = { $in: ids };
    }
    if (family && (await hasOlderLiveFamily(userId, family))) {
      where.createdAt = { $gte: family.startedAt };
    }

    await eventQuery().updateMany({ where, data: { seenAt: new Date() } });
  };

  /**
   * Reads only the newest marker, or an already-acknowledged older one makes a just-regenerated set
   * read as acknowledged. Ordered by `createdAt` *and* `id`, because two can share a millisecond.
   */
  const areCodesAcknowledged = async (userId: string): Promise<boolean> => {
    const latest = await eventQuery().findOne({
      where: { userId: userIdOf(userId), type: 'recovery_codes_issued' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    return Boolean(latest?.seenAt);
  };

  const acknowledgeCodes = async (userId: string): Promise<void> => {
    await eventQuery().updateMany({
      where: { userId: userIdOf(userId), type: 'recovery_codes_issued', seenAt: null },
      data: { seenAt: new Date() },
    });
  };

  /** When the account's current attempt window started, or null when it has expired (or never
   * started): an expired window counts as no failures. */
  const liveWindowStart = (state: MfaUserStateRow | null, since: Date): Date | null => {
    if (!state?.failedAttemptsWindowStartedAt) {
      return null;
    }
    const startedAt = new Date(state.failedAttemptsWindowStartedAt);
    return startedAt > since ? startedAt : null;
  };

  /**
   * Whether the account has spent its attempts in the current window. A read, so approximate under
   * concurrency: this is the check for paths that evaluate no code (creating a challenge, the
   * passkey options), while every code check reserves through `reserveAttempt`. Reservations in
   * flight count, as they did when the counter was event rows.
   */
  const isAccountThrottled = async (userId: string): Promise<boolean> => {
    const { maxUserAttempts, userAttemptWindow } = config();
    const since = new Date(Date.now() - userAttemptWindow * 1000);
    const state = await findState(userId);

    if (!liveWindowStart(state, since)) {
      return false;
    }
    return Number(state?.failedAttempts ?? 0) >= maxUserAttempts;
  };

  /**
   * The exact per-account tier. Checking `isAccountThrottled` and then verifying lets every
   * concurrent request read the same count, so a burst could spend far more than
   * `maxUserAttempts` guesses. So the attempt is counted *first*, on the account's state row:
   *  1. a window that has expired restarts at zero: `UPDATE ... SET failed_attempts = 0,
   *     window_started_at = now WHERE user_id = ? AND (window_started_at IS NULL OR
   *     window_started_at <= since)`. Two requests racing here both match only while the window is
   *     expired; the first restarts it and the second, re-evaluating its WHERE, matches nothing.
   *  2. the window start is read back, then one conditional increment, `... SET failed_attempts =
   *     failed_attempts + 1 WHERE user_id = ? AND window_started_at = <read> AND failed_attempts <
   *     max`, whose affected-row count is the decision. The database serialises the increments of
   *     one row, so no more than `maxUserAttempts` reservations are ever granted in a window. The
   *     reservation keeps the window it was counted in, and a refund applies only to that window:
   *     a refund landing after a restart must not lower the new window's count.
   * Each is one autocommit statement on one row, so the row lock lasts only that statement: a
   * factor removal holding `lockFactors`' lock makes it wait, never deadlock, because no
   * statement holds a lock while asking for another.
   *
   * The window is fixed, not rolling: it starts at the first attempt after the previous one
   * expired, and the count restarts when it ends.
   *
   * Every caller must `settle` in a `finally`. A spent `challenge` attempt keeps its count and
   * writes one `challenge_failed` notice row (the account holder's "someone has your password"); a
   * spent `setup` attempt keeps its count and writes nothing. Anything else -- a success, a refusal
   * that verified nothing, an error -- gives the attempt back, so only wrong codes count against
   * the account and a successful login writes no row at all.
   *
   * The state row is created on first use, outside any transaction (`ensureState`). None of the
   * callers runs inside one.
   */
  const reserveAttempt = async (
    userId: string,
    kind: AttemptKind = 'challenge'
  ): Promise<AttemptReservation | null> => {
    const { maxUserAttempts, userAttemptWindow } = config();
    const owner = { userId: userIdOf(userId) };
    const column = attemptsColumnName(USER_STATE_UID, 'failedAttempts');

    /**
     * The window start this attempt was counted under, `throttled`, `missing` (no state row) or
     * `retry`. The increment is bound to the window it read, so a reset landing between the read
     * and the increment makes it match nothing and the caller reads again.
     */
    const tryReserve = async (): Promise<
      { countedIn: Date | string } | 'throttled' | 'missing' | 'retry'
    > => {
      const now = new Date();
      const since = new Date(now.getTime() - userAttemptWindow * 1000);
      await stateQuery().updateMany({
        where: {
          ...owner,
          $or: [
            { failedAttemptsWindowStartedAt: null },
            { failedAttemptsWindowStartedAt: { $lte: since } },
            { failedAttempts: null },
          ],
        },
        data: { failedAttempts: 0, failedAttemptsWindowStartedAt: now },
      });
      const state = await findState(userId);
      if (!state) {
        return 'missing';
      }
      const windowStartedAt = state.failedAttemptsWindowStartedAt;
      if (!windowStartedAt) {
        return 'throttled';
      }
      const reserved = await strapi.db
        .queryBuilder(USER_STATE_UID)
        .where({
          ...owner,
          failedAttemptsWindowStartedAt: windowStartedAt,
          failedAttempts: { $lt: maxUserAttempts },
        })
        .increment(column, 1)
        .execute<number>();
      if (reserved === 1) {
        return { countedIn: windowStartedAt };
      }
      // The cap is reached, unless the window moved since the read: then try again
      const after = await findState(userId);
      return after &&
        String(after.failedAttemptsWindowStartedAt) !== String(windowStartedAt) &&
        Number(after.failedAttempts ?? 0) < maxUserAttempts
        ? 'retry'
        : 'throttled';
    };

    let countedIn: Date | string | null = null;
    // Bounded: each retry needs a window to have restarted in between, which takes a full window
    for (let tries = 0; tries < 3 && countedIn === null; tries += 1) {
      const outcome = await tryReserve();
      if (outcome === 'missing') {
        await ensureState(userId);
      } else if (outcome === 'throttled') {
        return null;
      } else if (outcome !== 'retry') {
        countedIn = outcome.countedIn;
      }
    }
    if (countedIn === null) {
      return null;
    }
    const windowStartedAt = countedIn;

    let spent = false;
    let settled = false;
    return {
      spend() {
        spent = true;
        // Announced for both kinds: the hub event is what the EE audit log records, and a setup
        // attempt against a pending secret belongs in that trail. It is not emailed either way.
        notify(userId, 'challenge_failed');
      },
      async settle() {
        if (settled) {
          return;
        }
        settled = true;
        if (spent) {
          if (kind === 'challenge') {
            await recordFailureNotice(userId);
          }
          return;
        }
        // Only in the window it was counted in: a refund after the window restarted would lower
        // the new window's count and let a burst past the cap. `> 0` keeps it from going negative.
        await strapi.db
          .queryBuilder(USER_STATE_UID)
          .where({
            ...owner,
            failedAttemptsWindowStartedAt: windowStartedAt,
            failedAttempts: { $gt: 0 },
          })
          .decrement(column, 1)
          .execute();
      },
    };
  };

  /** The notice row of a wrong code. The attempt is already counted, so a failed write costs the
   * account holder a notice, not the caller its response. */
  const recordFailureNotice = async (userId: string): Promise<void> => {
    try {
      await recordEvent(userId, 'challenge_failed');
    } catch (error) {
      strapi.log.error('Failed to record a two-factor challenge_failed event', error);
    }
  };

  // --- Passkeys -------------------------------------------------
  // Not beside the trusted-device composition above: this needs `isAccountThrottled`, and a `const`
  // is hoisted uninitialised, so composing earlier throws a TDZ ReferenceError at construction.
  const passkeys = createPasskeys({
    strapi,
    settings: () => readPasskeySettings(strapi),
    config,
    recordEvent,
    notify,
    isAccountThrottled,
    reserveAttempt,
    ensureUserState: ensureState,
  });

  // --- Step-up re-authentication --------------------------------
  // After `passkeys` and `assertFactor`'s dependencies, for the same TDZ reason.
  const stepUp = createStepUp({
    strapi,
    isEnrolled,
    hasActiveTotp,
    countUnusedRecoveryCodes,
    countUsablePasskeys: (userId) => passkeys.countPasskeys(userId),
    passkeysUsable: () => passkeysUsable(),
    assertFactor: (userId, code, only) => assertFactor(userId, code, only),
    assertPassword,
    verifyReauthAssertion: passkeys.verifyReauthAssertion,
    sessionFamily,
    announce(event, payload) {
      trackNotice(
        strapi.eventHub.emit(event, payload).catch((error) => {
          logNoticeError(`An event listener failed while handling ${event}`, { error });
        })
      );
    },
  });

  /**
   * Duplicated from `controllers/mfa.ts` so the service is safe for any caller. The controller keeps
   * its copy for the ordering, which is what stops an attempt being spent on a doomed request.
   */
  const assertPasskeyRegistrationAllowed = async (userId: string): Promise<void> => {
    if (!(await readPasskeySettings(strapi)).enabled) {
      throw new ValidationError(PASSKEYS_DISABLED);
    }
    // Any active factor: a passkey is added to an enrolled account, never as its first factor. The
    // v1 profile starts every account with an authenticator app, and there is no passwordless flow.
    if (!(await isEnrolled(userId))) {
      throw new ValidationError(PASSKEY_NEEDS_ENROLMENT);
    }
  };

  /** Which ways through a login challenge the account has, for the challenge response. Read before
   * the challenge is created, so a failure cannot orphan one. */
  const challengeFactors = async (userId: string): Promise<ChallengeFactors> => {
    const [totp, passkeyCount, recoveryCodes] = await Promise.all([
      hasActiveTotp(userId),
      passkeys.countPasskeys(userId),
      countUnusedRecoveryCodes(userId),
    ]);
    return {
      totp,
      // The relying party must resolve as well as the account holding a credential, so a
      // misconfigured deployment never offers a button every ceremony would refuse
      passkey: passkeyCount > 0 && passkeys.passkeysConfigured(),
      recoveryCode: recoveryCodes > 0,
    };
  };

  /** How many accounts hold an active passkey and no active authenticator app: what turning
   * passkeys off leaves with only their recovery codes. */
  const countPasskeyOnlyUsers = async (): Promise<number> => {
    const rows = (await factorQuery().findMany({
      where: { status: 'active' },
      select: ['userId', 'type'],
    })) as Array<{ userId: Data.ID; type: 'totp' | 'passkey' }>;
    const withPasskey = new Set<string>();
    const withTotp = new Set<string>();
    for (const row of rows) {
      (row.type === 'totp' ? withTotp : withPasskey).add(String(row.userId));
    }
    return Array.from(withPasskey).filter((id) => !withTotp.has(id)).length;
  };

  /** `pendingPasswordHash` stages a password reset on the challenge (see the model). */
  const createChallenge = async (
    userId: string,
    options: { pendingPasswordHash?: string } = {}
  ): Promise<{ token: string; expiresIn: number }> => {
    // Checked here as well as in `verifyChallenge`: throttling only one of the two leaves the
    // other as the way around it.
    if (await isAccountThrottled(userId)) {
      throw new RateLimitError();
    }

    const { challengeTtl } = config();
    // Sized as a credential: it is the only thing between an accepted password and a session.
    const token = crypto.randomBytes(32).toString('hex');

    await challengeQuery().create({
      data: {
        token: hashTrustToken(token),
        userId: userIdOf(userId),
        purpose: 'login',
        attempts: 0,
        expiresAt: new Date(Date.now() + challengeTtl * 1000),
        consumedAt: null,
        pendingPasswordHash: options.pendingPasswordHash ?? null,
      },
    });

    return { token, expiresIn: challengeTtl };
  };

  /** The DELETE is the consume: whoever removes the row wins, so a token cannot authorise two
   * operations even if both requests present a valid factor. */
  const consumeChallenge = async (challenge: {
    id: unknown;
    userId: string;
    pendingPasswordHash?: string | null;
  }): Promise<VerifyChallengeResult> => {
    const { count } = await challengeQuery().deleteMany({ where: { id: challenge.id } });

    if (count !== 1) {
      return { ok: false as const, reason: 'unusable' as const };
    }
    const userId = String(challenge.userId);
    return challenge.pendingPasswordHash
      ? { ok: true as const, userId, pendingPasswordHash: challenge.pendingPasswordHash }
      : { ok: true as const, userId };
  };

  /**
   * For `verifyChallenge` only, where an unreadable secret must read as "did not match" rather than
   * throw: propagating would make the recovery-code escape hatch unreachable at the one endpoint
   * that accepts it, and would skip the `challenge_failed` event that feeds the throttle.
   */
  const attemptTotp = async (userId: string, code: string) => {
    // An account whose only factor is a passkey has no app to check a code against: a wrong
    // recovery code, not a broken secret, and nothing for the operator's log
    if (!(await findTotp(userId, 'active'))) {
      return { valid: false as const };
    }
    try {
      return await verifyTotpForUser(userId, code);
    } catch (error) {
      // Fires only on a broken or absent secret, never on an ordinary wrong code, so it cannot be used
      // to flood the log.
      strapi.log.warn(
        `Two-factor verification could not check a TOTP code for admin user ${userId}. A recovery code is the way back into this account. Cause: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return { valid: false as const };
    }
  };

  /** No client-supplied factor selector: letting the caller pick which check runs is the classic
   * factor-switching bypass. */
  const verifyChallenge = async (token: string, code: string): Promise<VerifyChallengeResult> => {
    // `login` only: a step-up challenge must never complete a login
    const challenge = await challengeQuery().findOne({
      where: { token: hashTrustToken(token), purpose: 'login' },
    });

    if (!challenge || challenge.consumedAt) {
      return { ok: false as const, reason: 'unusable' as const };
    }

    // Fails closed: `new Date('nonsense') <= new Date()` is false, so a malformed `expiresAt` would
    // otherwise be a challenge that never expires.
    const expiresAt = new Date(challenge.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
      return { ok: false as const, reason: 'unusable' as const };
    }

    const attempt = await reserveAttempt(challenge.userId);
    if (!attempt) {
      return { ok: false as const, reason: 'throttled' as const };
    }
    try {
      return await checkChallengeCode(challenge, code, attempt);
    } finally {
      await attempt.settle();
    }
  };

  const checkChallengeCode = async (
    challenge: { id: unknown; userId: string; pendingPasswordHash?: string | null },
    code: string,
    attempt: AttemptReservation
  ): Promise<VerifyChallengeResult> => {
    // `returning` would be the obvious way to judge the new value, but it is unsupported on MySQL.
    // Runs *before* any code is checked, so a crash mid-verification still costs an attempt.
    const accepted = await strapi.db
      .queryBuilder(CHALLENGE_UID)
      .where({ id: challenge.id, attempts: { $lt: config().maxChallengeAttempts } })
      .increment(attemptsColumnName(), 1)
      .execute<number>();

    if (accepted !== 1) {
      // Refused, and the row left alone: a concurrent request may have won the last attempt and
      // already spent its TOTP step or single-use recovery code, and deleting the row here would
      // make its consume fail and burn that code. An exhausted row stays exhausted (nothing resets
      // `attempts`) and can only be removed, by the winner's consume or by the expiry sweep.
      return { ok: false as const, reason: 'exhausted' as const };
    }

    // Dispatch on the code's own shape, never on a client-supplied selector -- that is the
    // factor-switching bypass. It also stops a wrong 6-digit code buying one bcrypt per unused
    // recovery code on an unauthenticated endpoint.
    const normalised = normaliseRecoveryCode(code);

    // The TOTP branch needs the whitespace-stripped code, not the raw submission: `verifyTotp` only
    // trims the ends, so a display-formatted "123 456" dispatches here and then fails its digit check.
    if (normalised.length <= MAX_TOTP_CODE_LENGTH) {
      const totpResult = await attemptTotp(challenge.userId, code.replace(/\s+/g, ''));

      // Single-use across the account, not within one challenge, so a spent code cannot be replayed
      // against a freshly created one (RFC 6238 section 5.2).
      if (totpResult.valid && (await consumeTotpStep(challenge.userId, totpResult.step))) {
        return consumeChallenge(challenge);
      }
    }

    if (
      normalised.length === RECOVERY_CODE_LENGTH &&
      (await consumeRecoveryCode(challenge.userId, code))
    ) {
      await recordEvent(challenge.userId, 'recovery_code_used');
      return consumeChallenge(challenge);
    }

    // Also reached when the code matched no factor's shape. A path that charges one tier but not the
    // other is a hole in the other.
    attempt.spend();
    return { ok: false as const, reason: 'invalid' as const };
  };

  /**
   * Checks a second-factor code of a signed-in user, charging the account's attempt counter. Uses
   * `verifyTotpForUser`, not `attemptTotp`, so the "secret could not be read" error survives; a
   * recovery-shaped code never reaches that branch, so an account with an undecryptable secret can
   * still step up with a recovery code. `only` narrows the check to the kind the caller named,
   * never widens it.
   */
  const assertFactor = async (
    userId: string,
    code: string,
    only?: 'totp' | 'recovery'
  ): Promise<void> => {
    const attempt = await reserveAttempt(userId);
    if (!attempt) {
      throw new RateLimitError();
    }

    try {
      const normalised = normaliseRecoveryCode(code);

      // Without an authenticator app (a passkey-only account) only a recovery code can pass
      if (
        only !== 'recovery' &&
        normalised.length <= MAX_TOTP_CODE_LENGTH &&
        (await findTotp(userId, 'active'))
      ) {
        const totpResult = await verifyTotpForUser(userId, code.replace(/\s+/g, ''));
        if (totpResult.valid && (await consumeTotpStep(userId, totpResult.step))) {
          return;
        }
      }

      if (
        only !== 'totp' &&
        normalised.length === RECOVERY_CODE_LENGTH &&
        (await consumeRecoveryCode(userId, code))
      ) {
        await recordEvent(userId, 'recovery_code_used');
        return;
      }

      attempt.spend();
      throw new ValidationError('Invalid code', { code: MFA_ERROR_CODES.INVALID_CODE });
    } finally {
      await attempt.settle();
    }
  };

  /**
   * The removals that leave an account with no factor sign its other devices out inside their own
   * transaction, before the change is recorded: if the eviction fails, the removal rolls back and
   * the factor stays. Refuses rather than skip the eviction on a deployment without admin sessions.
   */
  const signOutForLastFactor = async (userId: string, keepSessionId?: string): Promise<void> => {
    if (!strapi.sessionManager?.hasOrigin('admin')) {
      throw new ApplicationError('Admin sessions could not be signed out');
    }
    await signOutOtherLogins(strapi.sessionManager('admin'), userId, keepSessionId);
  };

  /** Every factor, the passkeys included: a passkey that still satisfied challenges would be a
   * second factor on an account that has none. Called inside the caller's transaction. */
  const removeEveryFactor = async (userId: string): Promise<void> => {
    await factorQuery().deleteMany({ where: { userId: userIdOf(userId) } });
    await clearFactorlessCredentials(userId);
  };

  /** Inside the removal's transaction, once the last factor is gone: the other devices signed out,
   * then the `disabled` event. */
  const endLastFactor = async (
    userId: string,
    { keepSessionId, metadata = {} }: OwnFactorRemoval
  ): Promise<void> => {
    await signOutForLastFactor(userId, keepSessionId);
    await recordEvent(userId, 'disabled', metadata);
  };

  /**
   * The account holder turning two-factor authentication off. One transaction, all of it: the other
   * devices are signed out first, and a failure part way through (the eviction included) leaves
   * the factors, recovery codes and sessions as they were.
   */
  const disable = async (userId: string, removal: OwnFactorRemoval = {}): Promise<void> => {
    await strapi.db.transaction(async () => {
      await signOutForLastFactor(userId, removal.keepSessionId);
      await removeEveryFactor(userId);
      await recordEvent(userId, 'disabled', removal.metadata ?? {});
    });
    // After the commit, so a removal that was rolled back announces nothing
    notify(userId, 'disabled');
  };

  /**
   * What only makes sense beside an active factor: the recovery codes (a fallback, not a factor),
   * pending challenges, trusted devices and a pending passkey ceremony. Called inside the caller's
   * transaction once the account has no factor left.
   */
  const clearFactorlessCredentials = async (userId: string): Promise<void> => {
    const where = { userId: userIdOf(userId) };
    await recoveryQuery().deleteMany({ where });
    await challengeQuery().deleteMany({ where });
    await trustedDevices.clearTrustedDevices(userId);
    await factorQuery().deleteMany({ where: { ...where, status: 'pending' } });
    await stateQuery().updateMany({
      where,
      data: { passkeyRegistrationChallenge: null, passkeyRegistrationChallengeExpiresAt: null },
    });
  };

  /**
   * Serialises the factor removals of one account: the first statement of their transaction locks
   * the account's state row, so a second removal waits for the first to commit and then sees what
   * it removed. Without it, removing the app and the only passkey at once could each see the other
   * factor still there, and together leave a required account with none. SQLite runs one write
   * transaction at a time, and does not support the lock.
   */
  const lockFactors = async (userId: string): Promise<void> => {
    const client = strapi.db.dialect?.client;
    if (!client || client === 'sqlite') {
      return;
    }
    await strapi.db
      .queryBuilder(USER_STATE_UID)
      .select('id')
      .where({ userId: userIdOf(userId) })
      .forUpdate()
      .execute();
  };

  const requiredError = () =>
    new PolicyError(
      'Two-factor authentication is required for your account and cannot be disabled.',
      { code: MFA_ERROR_CODES.REQUIRED }
    );

  /**
   * Inside the removal's transaction, after a factor went: whether that was the last one. If it
   * was and the account must keep two-factor authentication, it throws, which rolls the removal
   * back: the decision is made on the state this transaction sees, not on an earlier read a
   * concurrent removal could have made stale. Otherwise a last factor leaves the account as
   * `disable` leaves it.
   */
  const settleAfterFactorRemoval = async (userId: string, required: boolean): Promise<boolean> => {
    if (await isEnrolled(userId)) {
      return false;
    }
    if (required) {
      throw requiredError();
    }
    await clearFactorlessCredentials(userId);
    return true;
  };

  /** Whether removing the authenticator app would leave the account with no factor at all. */
  const isTotpLastFactor = async (userId: string): Promise<boolean> =>
    (await passkeys.countStoredPasskeys(userId)) === 0;

  /** The refusals of `removeTotp` that need no credential, so the controller can run them before
   * a code is spent on a request that cannot succeed. */
  const assertTotpRemovable = async (userId: string): Promise<void> => {
    if (!(await findTotp(userId, 'active'))) {
      throw new ValidationError('Two-factor authentication is not set up for this account');
    }
    if (!(await isTotpLastFactor(userId)) && !(await passkeysUsable())) {
      throw new ValidationError(
        'Your passkeys cannot be used to log in right now, so your authenticator app cannot be removed.',
        { code: MFA_ERROR_CODES.TOTP_ONLY_USABLE_FACTOR }
      );
    }
  };

  /**
   * Removes the authenticator app, active and pending, and nothing else: the passkeys stay. When it
   * was the last factor the account is left exactly as `disable` leaves it, and refused when
   * `required` says the account must keep a factor. Refused while the passkeys left behind could
   * not be used to log in (the policy is off or the deployment cannot run a ceremony): the account
   * would keep challenging with only its recovery codes to answer.
   */
  const removeTotp = async (
    userId: string,
    { required, ...removal }: { required: boolean } & OwnFactorRemoval
  ): Promise<RemoveTotpResult> => {
    await assertTotpRemovable(userId);
    // Outside the transaction: a racing first insert fails on the unique index, which would abort
    // a Postgres transaction
    await ensureState(userId);
    const lastFactor = await strapi.db.transaction(async () => {
      await lockFactors(userId);
      await factorQuery().deleteMany({ where: { userId: userIdOf(userId), type: 'totp' } });
      if (await settleAfterFactorRemoval(userId, required)) {
        await endLastFactor(userId, removal);
        return true;
      }
      await recordEvent(userId, 'authenticator_removed', removal.metadata ?? {});
      return false;
    });

    notify(userId, lastFactor ? 'disabled' : 'authenticator_removed');
    return { lastFactor };
  };

  /** The account's own passkey removal: as `removeTotp`, the last factor is refused when
   * `required`, and otherwise leaves the account as `disable` leaves it. */
  const deletePasskey = async (
    userId: string,
    id: string,
    { required, ...removal }: { required: boolean } & OwnFactorRemoval
  ): Promise<{ deleted: boolean; lastFactor: boolean }> => {
    await ensureState(userId);
    let lastFactor = false;
    const deleted = await passkeys.deletePasskey(userId, id, {
      lock: () => lockFactors(userId),
      async afterDelete() {
        lastFactor = await settleAfterFactorRemoval(userId, required);
        if (lastFactor) {
          await endLastFactor(userId, removal);
        }
      },
    });
    if (deleted && lastFactor) {
      notify(userId, 'disabled');
    }
    return { deleted, lastFactor };
  };

  /** Whether removing passkey `id` would leave the account with no factor, so the controller can
   * apply `/mfa/disable`'s refusal before anything is spent. The service checks again, atomically. */
  const isPasskeyLastFactor = async (userId: string): Promise<boolean> =>
    !(await hasActiveTotp(userId)) && (await passkeys.countStoredPasskeys(userId)) <= 1;

  /**
   * An administrator removing another user's passkeys. When they were the user's last factor the
   * account is left as a reset leaves it: every session signed out, inside the transaction, so a
   * failed eviction puts the passkeys back. The events are recorded only when something was
   * removed, so an administrator acting on an empty list leaves no notice behind.
   */
  const clearPasskeys = async (
    userId: string,
    { byUserId }: { byUserId: string }
  ): Promise<{ count: number; lastFactor: boolean }> => {
    await ensureState(userId);
    const result = await strapi.db.transaction(async () => {
      await lockFactors(userId);
      const count = await passkeys.clearPasskeys(userId);
      const lastFactor = count > 0 ? await settleAfterFactorRemoval(userId, false) : false;
      if (lastFactor) {
        await signOutForLastFactor(userId);
        await recordEvent(userId, 'disabled', { byUserId });
      }
      if (count > 0) {
        await recordEvent(userId, 'passkey_removed', { byUserId, count });
      }
      return { count, lastFactor };
    });

    if (result.lastFactor) {
      notify(userId, 'disabled', { byUserId });
    }
    if (result.count > 0) {
      notify(userId, 'passkey_removed', { byUserId, count: result.count });
    }
    return result;
  };

  /**
   * Boot-time repair. The foreign keys remove a deleted user's rows; this covers a database where
   * they did not fire. And credentials that only make sense beside an active factor (recovery
   * codes, trusted devices, pending challenges) are removed for accounts that have none, so an
   * earlier enrolment's leftovers are never honoured. Events are kept for any existing user: they
   * are the notice history, not a credential.
   */
  const reconcileOrphanedRows = async (): Promise<number> => {
    const users = (await userQuery().findMany({ select: ['id'] })) as Array<{ id: Data.ID }>;
    const allIds = users.map((user) => userIdOf(user.id));

    // `$notIn: []` is not something to trust every dialect with; no ids means every row goes.
    const notIn = (ids: number[]) => (ids.length > 0 ? { userId: { $notIn: ids } } : {});

    let removed = 0;
    // Deleted users first, so a factor of theirs does not count as an enrolment below
    for (const uid of [FACTOR_UID, USER_STATE_UID, EVENT_UID, STEP_UP_UID]) {
      const result = await mfaQuery(uid).deleteMany({ where: notIn(allIds) });
      removed += result?.count ?? 0;
    }

    const activeFactors = (await factorQuery().findMany({
      where: { status: 'active' },
      select: ['userId'],
    })) as Array<{ userId: Data.ID }>;
    const enrolledIds = Array.from(new Set(activeFactors.map((factor) => userIdOf(factor.userId))));
    for (const uid of [RECOVERY_CODE_UID, CHALLENGE_UID, TRUSTED_DEVICE_UID]) {
      const result = await mfaQuery(uid).deleteMany({ where: notIn(enrolledIds) });
      removed += result?.count ?? 0;
    }

    return removed;
  };

  /**
   * Housekeeping: expired challenges are already rejected on read, so nothing depends on this
   * running. The DELETE is unbounded by choice -- `createChallenge` is throttled and rate limited,
   * so the expired set stays small.
   */
  const sweepExpiredChallenges = async (): Promise<number> => {
    const result = await challengeQuery().deleteMany({
      where: { expiresAt: { $lt: new Date() } },
    });

    return result?.count ?? 0;
  };

  const warnOnFailure = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      strapi.log.warn(
        `Could not ${what}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  /**
   * Boot-time housekeeping, called from the admin bootstrap. None of it may stop the admin from
   * booting: expired and orphaned rows are already refused on read.
   */
  const bootstrap = async (): Promise<void> => {
    // In every state of the flag: the boot that turns it back on needs to know it was off
    await warnOnFailure('record the two-factor feature state', syncFeatureState);

    if (!isEnabled()) {
      return;
    }

    if (!canEncryptSecrets()) {
      strapi.log.error(
        'Admin two-factor authentication is enabled but the admin encryption key (admin.secrets.encryptionKey, usually ENCRYPTION_KEY) is not configured, so nobody can set it up. Set the key and restart.'
      );
    }

    const sweep = () =>
      warnOnFailure(
        'sweep expired two-factor challenges, step-ups or trusted devices',
        async () => {
          await sweepExpiredChallenges();
          await stepUp.sweepExpiredStepUps();
          await trustedDevices.sweepExpiredTrustedDevices();
        }
      );

    await sweep();
    strapi.cron.add({ sweepExpiredMfaRows: { task: sweep, options: '0 30 3 * * *' } });

    // Boot only: rows lose their owner's enrolment only through a schema change, which restarts
    await warnOnFailure('reconcile two-factor rows with admin users', async () => {
      const removed = await reconcileOrphanedRows();
      if (removed > 0) {
        strapi.log.warn(
          `Removed ${removed} two-factor rows belonging to deleted or unenrolled admin users.`
        );
      }
    });

    // In the startup log, where an operator looks, rather than as silently hidden passkey surfaces
    await warnOnFailure(
      'check the passkey relying-party configuration',
      passkeys.warnIfPasskeysMisconfigured
    );
  };

  return {
    bootstrap,
    isEnabled,
    canEncryptSecrets,
    config,
    isEnrolled,
    hasActiveTotp,
    hasUsableFactor,
    usableFactorUserIds,
    challengeFactors,
    countPasskeyOnlyUsers,
    summariseUser,
    summariseUsers,
    isExemptFromMfa,
    isMfaRequiredFor,
    requiredForUsers,
    exemptRoleIds,
    enforce,
    isLocked,
    clearGraceIfStale,
    syncFeatureState,
    unlock,
    resetUser,
    purgeUser,
    assertEnrolmentPossible,
    beginEnrolment,
    completeEnrolment,
    verifyTotpForUser,
    consumeTotpStep,
    issueRecoveryCodes,
    consumeRecoveryCode,
    countUnusedRecoveryCodes,
    recordEvent,
    notify,
    sendNotice,
    settlePendingNotices,
    pruneEvents,
    unseenEvents,
    recentEvents,
    sessionFamily,
    claimRequestEvents,
    markEventsSeen,
    areCodesAcknowledged,
    acknowledgeCodes,
    isAccountThrottled,
    reserveAttempt,
    enforcementImpact,
    createChallenge,
    verifyChallenge,
    assertFactor,
    describeStepUp: stepUp.describe,
    issueStepUp: stepUp.issue,
    peekStepUp: stepUp.peek,
    consumeStepUp: stepUp.consume,
    sweepExpiredStepUps: stepUp.sweepExpiredStepUps,
    disable,
    removeTotp,
    assertTotpRemovable,
    isTotpLastFactor,
    isPasskeyLastFactor,
    sweepExpiredChallenges,
    reconcileOrphanedRows,
    trustDevice: trustedDevices.trustDevice,
    consumeTrustedDevice: trustedDevices.consumeTrustedDevice,
    listTrustedDevices: trustedDevices.listTrustedDevices,
    revokeTrustedDevice: trustedDevices.revokeTrustedDevice,
    revokeAllTrustedDevices: trustedDevices.revokeAllTrustedDevices,
    clearTrustedDevices: trustedDevices.clearTrustedDevices,
    clearAllTrustedDevices: trustedDevices.clearAllTrustedDevices,
    sweepExpiredTrustedDevices: trustedDevices.sweepExpiredTrustedDevices,
    trustedDeviceSettings: trustedDevices.trustedDeviceSettings,
    async passkeyRegistrationOptions(userId: string) {
      await assertPasskeyRegistrationAllowed(userId);
      return passkeys.passkeyRegistrationOptions(userId);
    },
    async registerPasskey(userId: string, name: string, registration: RegistrationResponseJSON) {
      await assertPasskeyRegistrationAllowed(userId);
      return passkeys.registerPasskey(userId, name, registration);
    },
    listPasskeys: passkeys.listPasskeys,
    countPasskeys: passkeys.countPasskeys,
    countStoredPasskeys: passkeys.countStoredPasskeys,
    countAllPasskeys: passkeys.countAllPasskeys,
    passkeysUsable,
    deletePasskey,
    clearPasskeys,
    authenticationOptions: passkeys.authenticationOptions,
    verifyAssertion: passkeys.verifyAssertion,
    async reauthenticationOptions(userId: string, familyId: string) {
      if (!(await passkeysUsable()) || (await passkeys.countPasskeys(userId)) === 0) {
        throw new ValidationError('This account cannot confirm an action with a passkey', {
          code: MFA_ERROR_CODES.REAUTH_METHOD_NOT_ALLOWED,
        });
      }
      return passkeys.reauthenticationOptions(userId, familyId);
    },
    passkeySettings: passkeys.passkeySettings,
    passkeysConfigured: passkeys.passkeysConfigured,
    warnIfPasskeysMisconfigured: passkeys.warnIfPasskeysMisconfigured,
  };
};

export default createMfaService;
