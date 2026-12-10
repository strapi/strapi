import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { errors } from '@strapi/utils';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Core, Data } from '@strapi/types';
import { MAX_PASSKEYS_PER_USER, type Passkey } from '../../../shared/contracts/mfa';
import type { PasskeySettings } from '../../../shared/contracts/security-settings';
import type { MfaConfig } from '../config/mfa';
import type { AttemptReservation, MfaEventMetadata, MfaEventType } from './mfa';
import { warnOnce } from './security-settings';
import { hashTrustToken } from './mfa-trusted-devices';
import { createMfaQuery } from '../mfa/query';
import { CHALLENGE_UID, FACTOR_UID, USER_STATE_UID } from '../mfa/models';

const { RateLimitError, ValidationError } = errors;

const USER_UID = 'admin::user';

/** Refuses the eleventh rather than evicting the oldest, unlike trusted devices: deleting a
 * security key somebody may be holding in their hand is not ours to do. */
export { MAX_PASSKEYS_PER_USER };

const PASSKEY_CEREMONY_TTL_SECONDS = 300;

/** varchar(255), so the unique index stays portable across dialects. WebAuthn permits up to 1023
 * bytes, but no authenticator in practice produces one longer than this. */
const MAX_CREDENTIAL_ID_LENGTH = 255;

const RP_NAME = 'Strapi';

/** The first two are shared across every failure of their kind, so a caller cannot distinguish an
 * expired challenge from a wrong credential. The last four name something the caller can fix. */
export const PASSKEY_VERIFY_FAILED = 'Could not verify that passkey.';
export const PASSKEY_REGISTRATION_FAILED = 'That passkey could not be verified.';
export const PASSKEY_CAP_MESSAGE = `You can register at most ${MAX_PASSKEYS_PER_USER} passkeys.`;
export const PASSKEYS_DISABLED = 'Passkeys are disabled';
export const PASSKEY_NEEDS_ENROLMENT = 'Set up two-factor authentication before adding a passkey.';
export const PASSKEY_RP_NOT_CONFIGURED =
  'Passkeys are not configured for this deployment. Set admin.auth.mfa.webauthn.rpId.';

export interface WebauthnRp {
  rpId: string;
  origins: string[];
}

/**
 * An approximation of the public suffix list, erring in one direction on purpose: a missing suffix
 * is caught by the browser's own `SecurityError`, while refusing a host that is NOT a public
 * suffix locks a legitimate deployment out with no override. Matching on shape rather than
 * membership is what makes that mistake, to real domains like `co.io`.
 */
const KNOWN_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'net.uk',
  'sch.uk',
  'co.jp',
  'ne.jp',
  'or.jp',
  'ac.jp',
  'go.jp',
  'co.kr',
  'or.kr',
  'ne.kr',
  'go.kr',
  'co.nz',
  'net.nz',
  'org.nz',
  'ac.nz',
  'govt.nz',
  'co.za',
  'org.za',
  'net.za',
  'ac.za',
  'gov.za',
  'co.in',
  'net.in',
  'org.in',
  'gov.in',
  'ac.in',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'gov.au',
  'com.br',
  'net.br',
  'org.br',
  'gov.br',
  'edu.br',
  'com.mx',
  'org.mx',
  'gob.mx',
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'ac.cn',
  'com.tr',
  'net.tr',
  'org.tr',
  'gov.tr',
  'edu.tr',
  'co.il',
  'org.il',
  'net.il',
  'ac.il',
  'gov.il',
  'com.sg',
  'edu.sg',
  'gov.sg',
  'net.sg',
  'org.sg',
  'com.hk',
  'edu.hk',
  'gov.hk',
  'net.hk',
  'org.hk',
  'com.tw',
  'net.tw',
  'org.tw',
  'gov.tw',
  'edu.tw',
  'com.ar',
  'net.ar',
  'org.ar',
  'gov.ar',
  'edu.ar',
  'com.pl',
  'net.pl',
  'org.pl',
  'gov.pl',
  'edu.pl',
  'com.my',
  'net.my',
  'org.my',
  'gov.my',
  'edu.my',
  'com.vn',
  'net.vn',
  'org.vn',
  'gov.vn',
  'edu.vn',
  'com.ua',
  'net.ua',
  'org.ua',
  'gov.ua',
  'co.id',
  'or.id',
  'ac.id',
  'go.id',
  'net.id',
  'web.id',
  'co.th',
  'ac.th',
  'go.th',
  'or.th',
  'net.th',
  'com.ph',
  'net.ph',
  'org.ph',
  'gov.ph',
  'com.pk',
  'com.bd',
  'com.sa',
  'com.eg',
  'com.ng',
  'com.pe',
  'com.ec',
  'com.uy',
  'com.ve',
  'com.do',
  'com.gt',
  'com.py',
  'com.bo',
  'co.ke',
  'co.tz',
  'co.ug',
  'co.zw',
  'co.bw',
]);

const stripBrackets = (host: string): string => host.replace(/^\[/, '').replace(/\]$/, '');

/** The normalised value is what is RETURNED, not merely what is checked: a trailing root dot is
 * not a relying-party id any browser accepts. */
const normalizeHost = (host: string): string => {
  // A loop, not `/\.+$/`: that pattern backtracks quadratically on a long run of dots that is
  // not at the end, and this runs on configuration, so on every passkey request.
  let normalized = host.toLowerCase();
  while (normalized.endsWith('.')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
};

const isPublicSuffix = (rpId: string): boolean => {
  if (rpId === 'localhost') {
    return false;
  }
  if (!rpId.includes('.')) {
    return true;
  }
  return KNOWN_PUBLIC_SUFFIXES.has(rpId);
};

const isSecureOrigin = (url: URL): boolean =>
  url.protocol === 'https:' ||
  (url.protocol === 'http:' && stripBrackets(url.hostname) === 'localhost');

/**
 * The relying-party identity every ceremony runs against: `admin.absoluteUrl`'s hostname and
 * origin (computed at boot in `packages/core/core/src/configuration`, so the admin
 * server reads it with no import from `@strapi/core`), overridable by
 * `admin.auth.mfa.webauthn.rpId` and `admin.auth.mfa.webauthn.origins`.
 *
 * Deliberately *not* the request's `Origin` header, though that would need no configuration and
 * survive any proxy: the fixed relying-party identity is the check WebAuthn's phishing resistance
 * rests on, and taking it from the request makes it attacker-influenceable, so a credential could
 * end up bound to a hostname the deployment never meant to serve.
 *
 * Derivation is not "works with no configuration at all". `getAbsoluteAdminUrl`
 * (`packages/core/core/src/configuration/urls.ts`) only rewrites the host to `localhost`
 * when `config.environment === 'development'`; in production, with the default `server.url` of ''
 * and the `HOST=0.0.0.0` every `create-strapi-app` template writes, `admin.absoluteUrl` is
 * `http://0.0.0.0:1337/admin`. So every refusal below names the config key that fixes it, and the
 * cause is logged (once per process, through the one `warnOnce` surface) at error level, because
 * the operator has an action. The thrown message is the same for all of them: on the two
 * unauthenticated login routes the caller holds only a challenge token and deployment
 * information is not theirs to learn.
 */
export const resolveWebauthnRp = (strapi: Core.Strapi): WebauthnRp => {
  // `[admin.auth.mfa]`, not the helper's `[security-settings]` default: an operator greps for the
  // config key, not the store.
  // An IP literal is the default production shape (see above), so it is every deployment that has
  // not set up passkeys, most of which never will: a warning, not an error, there.
  const refuse = (cause: string, level: 'warn' | 'error' = 'error'): never => {
    warnOnce(strapi, 'webauthn.rp', cause, level, '[admin.auth.mfa]');
    throw new ValidationError(PASSKEY_RP_NOT_CONFIGURED);
  };

  const configuredRpId = strapi.config.get<string | undefined>('admin.auth.mfa.webauthn.rpId');
  const configuredOrigins = strapi.config.get<string[] | undefined>(
    'admin.auth.mfa.webauthn.origins'
  );
  const adminUrl = strapi.config.get<string | undefined>('admin.absoluteUrl');

  let derived: URL | null = null;
  if (typeof adminUrl === 'string' && adminUrl.length > 0) {
    try {
      derived = new URL(adminUrl);
    } catch {
      derived = null;
    }
  }

  let rpId: string;
  if (typeof configuredRpId === 'string' && configuredRpId.length > 0) {
    rpId = normalizeHost(configuredRpId);
  } else if (derived) {
    rpId = normalizeHost(stripBrackets(derived.hostname));
  } else {
    rpId = '';
  }

  if (!rpId) {
    return refuse(
      `admin.absoluteUrl (${JSON.stringify(adminUrl ?? null)}) is not a URL a relying-party id can be derived from. Set admin.auth.mfa.webauthn.rpId.`
    );
  }

  if (rpId.startsWith('.')) {
    return refuse(
      `rpId "${rpId}" starts with "." which is not a valid host. Set admin.auth.mfa.webauthn.rpId.`
    );
  }

  if (isIP(stripBrackets(rpId)) !== 0) {
    return refuse(
      `rpId "${rpId}" is an IP literal, which no browser accepts as a relying-party id -- only "localhost" works without a domain. Set admin.auth.mfa.webauthn.rpId.`,
      'warn'
    );
  }

  if (isPublicSuffix(rpId)) {
    return refuse(
      `rpId "${rpId}" is a public suffix (or a bare label), which browsers reject. Set admin.auth.mfa.webauthn.rpId to the registrable domain the admin panel is served from.`
    );
  }

  if (configuredOrigins !== undefined && !Array.isArray(configuredOrigins)) {
    return refuse(
      `admin.auth.mfa.webauthn.origins (${JSON.stringify(configuredOrigins)}) must be an array of origin strings, not a ${typeof configuredOrigins}. Set admin.auth.mfa.webauthn.origins.`
    );
  }

  let candidates: string[];
  if (Array.isArray(configuredOrigins) && configuredOrigins.length > 0) {
    candidates = configuredOrigins;
  } else if (derived) {
    candidates = [derived.origin];
  } else {
    candidates = [];
  }

  if (candidates.length === 0) {
    return refuse(
      'no expected origin could be derived from admin.absoluteUrl. Set admin.auth.mfa.webauthn.origins.'
    );
  }

  const origins: string[] = [];
  for (const candidate of candidates) {
    let url: URL;
    try {
      url = new URL(String(candidate));
    } catch {
      return refuse(
        `origin ${JSON.stringify(candidate)} is not a URL. Set admin.auth.mfa.webauthn.origins.`
      );
    }

    if (!isSecureOrigin(url)) {
      return refuse(
        `origin "${url.origin}" is not a secure context: every expected origin must be https:, or http://localhost[:port]. Set admin.auth.mfa.webauthn.origins.`
      );
    }

    // The leading dot is load-bearing: `host.endsWith(rpId)` accepts "evil-example.com" for
    // "example.com". Run for every origin, since the dangerous case is `origins` configured against a
    // derived rpId, where nothing else relates the two.
    const host = stripBrackets(url.hostname);
    if (host !== rpId && !host.endsWith(`.${rpId}`)) {
      return refuse(
        `origin "${url.origin}" is neither the relying party "${rpId}" nor a subdomain of it. Set admin.auth.mfa.webauthn.rpId and admin.auth.mfa.webauthn.origins so they agree.`
      );
    }

    origins.push(url.origin);
  }

  return { rpId, origins };
};

/** A row of `admin::mfa-factor` with `type: 'passkey'`. */
export interface PasskeyRow {
  id: Data.ID;
  userId: Data.ID;
  credentialId: string;
  publicKey: string;
  /** `biginteger` reads back from the database as a string, so every use passes `Number(...)`. */
  counter: string | number;
  transports?: string | null;
  name: string;
  aaguid?: string | null;
  deviceType?: 'singleDevice' | 'multiDevice' | null;
  backupEligible?: boolean | null;
  backedUp?: boolean | null;
  lastUsedAt?: Date | string | null;
  createdAt: Date | string;
}

/** 32 random bytes: the WebAuthn user handle, which carries nothing about the account. */
const WEBAUTHN_USER_HANDLE_BYTES = 32;

/** Base64URL, as `assertion.response.userHandle` arrives. */
const generateUserHandle = (): string =>
  isoBase64URL.fromBuffer(new Uint8Array(crypto.randomBytes(WEBAUTHN_USER_HANDLE_BYTES)));

type PasskeyNotice = 'passkey_registered' | 'passkey_removed' | 'passkey_used';

export interface PasskeyDeps {
  strapi: Core.Strapi;
  settings: () => Promise<PasskeySettings>;
  config: () => MfaConfig;
  recordEvent: (
    userId: string,
    type: MfaEventType,
    metadata?: MfaEventMetadata
  ) => Promise<unknown>;
  notify: (
    userId: string,
    // `challenge_failed` too: a wrong passkey on the verify path is announced like a wrong code.
    type: PasskeyNotice | 'challenge_failed',
    extra?: { byUserId?: string; count?: number }
  ) => void;
  isAccountThrottled: (userId: string) => Promise<boolean>;
  /** See `reserveAttempt` in `mfa.ts`: the exact per-account tier on the verify path. */
  reserveAttempt: (userId: string) => Promise<AttemptReservation | null>;
  /** Creates the user's `admin::mfa-user-state` row if it does not exist yet. */
  ensureUserState: (userId: string) => Promise<unknown>;
}

// `new Date(undefined).toISOString()` throws, so a hand-edited row must not turn a list read into
// a 500. The epoch fallback reads as "unknown".
const toIso = (value: Date | string): string => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
};

/** The only shape a passkey ever leaves the server in. */
const toPublicPasskey = (row: PasskeyRow): Passkey => ({
  id: String(row.id),
  name: row.name,
  createdAt: toIso(row.createdAt),
  lastUsedAt: row.lastUsedAt ? toIso(row.lastUsedAt) : null,
});

const splitTransports = (value?: string | null): AuthenticatorTransport[] | undefined => {
  const parts = (value ?? '').split(',').filter(Boolean);
  return parts.length > 0 ? (parts as AuthenticatorTransport[]) : undefined;
};

/** Read out of `clientDataJSON`, so the consume below is conditional on *the submitted ceremony*
 * rather than on "any pending ceremony". Malformed input returns null, never throws. */
const readCeremonyChallenge = (registration: RegistrationResponseJSON): string | null => {
  const clientDataJSON = registration?.response?.clientDataJSON;
  if (typeof clientDataJSON !== 'string' || clientDataJSON.length === 0) {
    return null;
  }
  try {
    const decoded = Buffer.from(isoBase64URL.toBuffer(clientDataJSON)).toString('utf8');
    const parsed = JSON.parse(decoded) as { challenge?: unknown };
    return typeof parsed.challenge === 'string' && parsed.challenge.length > 0
      ? parsed.challenge
      : null;
  } catch {
    return null;
  }
};

/**
 * Which challenges a ceremony may use. A login ceremony takes only `login` challenges. A step-up
 * takes only a `reauth` challenge issued to the same user and login family, so a challenge token
 * can neither start a session for a step-up nor step up another login.
 */
export type ChallengeScope =
  { purpose: 'login' } | { purpose: 'reauth'; userId: string; familyId: string };

const LOGIN_SCOPE: ChallengeScope = { purpose: 'login' };

const scopeWhere = (scope: ChallengeScope) =>
  scope.purpose === 'login'
    ? { purpose: 'login' }
    : { purpose: 'reauth', userId: Number(scope.userId), familyId: scope.familyId };

/** Every function that decides anything keys on `userId`, and the login-path credential lookup is
 * owner-scoped in the `where` itself: a global lookup plus an owner comparison is the same thing
 * only until somebody edits it. */
export const createPasskeys = ({
  strapi,
  settings,
  config,
  recordEvent,
  notify,
  isAccountThrottled,
  reserveAttempt,
  ensureUserState,
}: PasskeyDeps) => {
  const mfaQuery = createMfaQuery(strapi);
  // Passkeys are the `passkey` rows of the factor table: every `where` below goes through `owned`
  // or names the type, so no statement here can reach a TOTP factor.
  const query = () => mfaQuery(FACTOR_UID);
  const stateQuery = () => mfaQuery(USER_STATE_UID);
  const userQuery = () => strapi.db.query(USER_UID);
  const owned = (userId: string) => ({ userId: Number(userId), type: 'passkey' });
  const ALL_PASSKEYS = { type: 'passkey' };

  /** The true row count, policy or no policy: the cap must not depend on the setting. */
  const countRows = (userId: string): Promise<number> => query().count({ where: owned(userId) });

  const readUserHandle = async (userId: string): Promise<string | null> => {
    const state = (await stateQuery().findOne({
      where: { userId: Number(userId) },
      select: ['webauthnUserHandle'],
    })) as { webauthnUserHandle?: string | null } | null;
    return state?.webauthnUserHandle ?? null;
  };

  /**
   * The account's WebAuthn user handle, created at its first registration ceremony. Random rather
   * than the database id, so a credential reveals nothing about the account and the handle does not
   * change meaning when ids are reused across instances. Two first ceremonies can race: the write
   * only fills an empty column, and both read back the one that won.
   */
  const ensureUserHandle = async (userId: string): Promise<string> => {
    const existing = await readUserHandle(userId);
    if (existing) {
      return existing;
    }
    await ensureUserState(userId);
    await stateQuery().updateMany({
      where: { userId: Number(userId), webauthnUserHandle: null },
      data: { webauthnUserHandle: generateUserHandle() },
    });
    const handle = await readUserHandle(userId);
    if (!handle) {
      throw new Error(`Could not store the WebAuthn user handle of admin user ${userId}`);
    }
    return handle;
  };

  const challengeQuery = () => mfaQuery(CHALLENGE_UID);

  /** The physical attempts column, for the one statement the query engine cannot express as
   * `updateMany`: an increment. A migration problem surfaces here as an error, not as an UPDATE
   * that affects nothing and so reads as "exhausted". */
  const attemptsColumnName = (): string => {
    const metadata = strapi.db.metadata.get(CHALLENGE_UID);
    // @ts-expect-error - columnName exists only on scalar attributes; the union type does not
    // know that.
    const attemptsColumn: string | undefined = metadata.attributes.attempts?.columnName;

    if (!attemptsColumn) {
      throw new Error(
        'Could not resolve the physical column name for admin::mfa-challenge.attempts'
      );
    }

    return attemptsColumn;
  };

  /** Mirrors `verifyChallenge`'s opening checks, including the fail-closed expiry: without the NaN
   * guard a malformed `expiresAt` is a challenge that never expires. */
  const usableChallenge = async (
    challengeToken: string,
    scope: ChallengeScope
  ): Promise<{
    id: unknown;
    userId: string;
    webauthnChallenge?: string | null;
    pendingPasswordHash?: string | null;
  } | null> => {
    const challenge = await challengeQuery().findOne({
      where: { token: hashTrustToken(challengeToken), ...scopeWhere(scope) },
    });
    if (!challenge || challenge.consumedAt) {
      return null;
    }

    const expiresAt = new Date(challenge.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
      return null;
    }

    return challenge;
  };

  const authenticationOptions = async (
    challengeToken: string,
    scope: ChallengeScope = LOGIN_SCOPE
  ): Promise<PublicKeyCredentialRequestOptionsJSON> => {
    const challenge = await usableChallenge(challengeToken, scope);
    if (!challenge) {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }
    const userId = String(challenge.userId);

    // Checked but not charged: this handler evaluates no factor, so it costs no attempt -- and
    // checking the throttle and the challenge's usability is what stops it being an unmetered
    // oracle.
    if (await isAccountThrottled(userId)) {
      throw new RateLimitError();
    }

    // Checked before the row read, matching `verifyAssertion`'s own ordering: the two halves of
    // this pair should agree, and the policy check is the cheaper one, so a deployment with
    // passkeys switched off performs no credential query at all.
    if (!(await settings()).enabled) {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }

    const rows = (await query().findMany({
      where: owned(userId),
      select: ['credentialId', 'transports'],
    })) as Array<Pick<PasskeyRow, 'credentialId' | 'transports'>>;

    // One credentialId that is not valid base64url makes `generateAuthenticationOptions` throw a bare
    // `Error`: a 500 on an unauthenticated route that echoes the stored id back and bricks passkey
    // login for that user entirely. Filtering before the `length === 0` check is what makes an
    // all-corrupt set fail closed with the generic message.
    const usable = rows.filter((row) => {
      if (isoBase64URL.isBase64URL(row.credentialId)) {
        return true;
      }
      strapi.log.error(
        `Passkey row for admin user ${userId} has a credentialId that is not valid base64url and was skipped when building allowCredentials: ${row.credentialId}`
      );
      return false;
    });

    // The client gates on `factors.passkey` and should not have called; either way this is the
    // same generic message as every other failure of this pair.
    if (usable.length === 0) {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }

    // On these two unauthenticated routes an RP refusal returns the generic message and writes
    // the actionable detail to the log (`resolveWebauthnRp` already did): the config key is
    // deployment information and the caller holds only a challenge token.
    let rp: WebauthnRp;
    try {
      rp = resolveWebauthnRp(strapi);
    } catch {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }

    const options = await generateAuthenticationOptions({
      rpID: rp.rpId,
      allowCredentials: usable.map((row) => ({
        id: row.credentialId,
        transports: splitTransports(row.transports),
      })),
      userVerification: 'preferred',
    });

    // No `consumedAt IS NULL` guard: a spent challenge is a deleted row, so the id match is the whole
    // check. The affected-row count below catches one consumed concurrently since the read.
    const { count: written } = await challengeQuery().updateMany({
      where: { id: challenge.id },
      data: { webauthnChallenge: options.challenge },
    });

    if (written !== 1) {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }

    return options;
  };

  const verifyAssertion = async (
    challengeToken: string,
    assertion: AuthenticationResponseJSON,
    scope: ChallengeScope = LOGIN_SCOPE
  ): Promise<{ userId: string; pendingPasswordHash?: string }> => {
    const challenge = await usableChallenge(challengeToken, scope);
    if (!challenge) {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }
    const userId = String(challenge.userId);

    const attempt = await reserveAttempt(userId);
    if (!attempt) {
      throw new RateLimitError();
    }
    try {
      return await checkAssertion(challenge, userId, assertion, attempt);
    } finally {
      await attempt.settle();
    }
  };

  const checkAssertion = async (
    challenge: {
      id: unknown;
      webauthnChallenge?: string | null;
      pendingPasswordHash?: string | null;
    },
    userId: string,
    assertion: AuthenticationResponseJSON,
    attempt: AttemptReservation
  ): Promise<{ userId: string; pendingPasswordHash?: string }> => {
    // Turning the policy off keeps the rows, so this is what stops them being accepted at login.
    if (!(await settings()).enabled) {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }

    // `verifyChallenge`'s conditional increment, run *before* any verification so a request that
    // crashes mid-verification has still cost an attempt. Both tiers are charged on this path:
    // charging one but not the other is a hole in the other, and a passkey path that charged
    // neither would be the way around the throttle entirely.
    const accepted = await strapi.db
      .queryBuilder(CHALLENGE_UID)
      .where({ id: challenge.id, attempts: { $lt: config().maxChallengeAttempts } })
      .increment(attemptsColumnName(), 1)
      .execute<number>();

    if (accepted !== 1) {
      // The cap was already reached. Destroy the challenge rather than leave a dead row, exactly
      // as `verifyChallenge` does for `exhausted`.
      await challengeQuery().deleteMany({ where: { id: challenge.id } });
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }

    /** One spent attempt at the account tier too, then the one generic message. */
    const fail = async (): Promise<never> => {
      attempt.spend();
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    };

    // The client called verify without calling options.
    if (!challenge.webauthnChallenge) {
      return fail();
    }

    const credentialId = typeof assertion?.id === 'string' ? assertion.id : '';
    if (!credentialId) {
      return fail();
    }

    // Owner-scoped in the `where` itself, so a valid assertion from another account finds no row.
    const row = (await query().findOne({
      where: { ...owned(userId), credentialId },
    })) as PasskeyRow | null;
    if (!row) {
      return fail();
    }

    // Resolved here, not earlier, so a misconfiguration cannot be told apart from a bad credential.
    // A refusal charges no event: it is a deployment fault, not a verification outcome.
    let rp: WebauthnRp;
    try {
      rp = resolveWebauthnRp(strapi);
    } catch {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: assertion,
        expectedChallenge: challenge.webauthnChallenge,
        expectedOrigin: rp.origins,
        expectedRPID: rp.rpId,
        requireUserVerification: false,
        credential: {
          id: row.credentialId,
          publicKey: isoBase64URL.toBuffer(row.publicKey),
          // `biginteger` reads back from the database as a string; the library wants a number.
          counter: Number(row.counter),
          transports: splitTransports(row.transports),
        },
      });
    } catch (error) {
      // The library raises on a counter regression (the clone signal) and skips the check when both
      // counters are 0, which most platform passkeys report forever.
      strapi.log.warn(
        `A passkey assertion could not be verified for admin user ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return fail();
    }

    if (!verification.verified) {
      return fail();
    }

    // A discoverable credential returns the user handle it was registered with. When it does, it
    // must be this account's: a credential registered for another account (or before the account's
    // handle existed) is not this account's factor, whatever row it matched.
    const userHandle = assertion.response?.userHandle;
    if (userHandle) {
      const expected = await readUserHandle(userId);
      if (!expected || userHandle !== expected) {
        return fail();
      }
    }

    // `consumeChallenge`'s DELETE again, run *before* the row update and the notice, so only the
    // racer that wins the consume touches the counter or announces success.
    const { count: consumed } = await challengeQuery().deleteMany({
      where: { id: challenge.id },
    });
    if (consumed !== 1) {
      throw new ValidationError(PASSKEY_VERIFY_FAILED);
    }

    // Scoped by `userId` as well as `id`: an owner check that lives only on the read is one
    // reordering away from being no check at all.
    await query().update({
      where: { id: row.id, ...owned(userId) },
      data: {
        counter: verification.authenticationInfo.newCounter,
        // A synced passkey can be backed up after it was registered
        backedUp: verification.authenticationInfo.credentialBackedUp,
        lastUsedAt: new Date(),
      },
    });

    // Hub only, no row -- the same treatment `trusted_device_used` gets: audit-visible, but not
    // worth a persisted event per login.
    notify(userId, 'passkey_used');

    // A staged password reset rides on the challenge, whichever factor satisfied it.
    return challenge.pendingPasswordHash
      ? { userId, pendingPasswordHash: challenge.pendingPasswordHash }
      : { userId };
  };

  /**
   * The options of a passkey step-up: a `reauth` challenge bound to the user and their login
   * family, then the same options a login ceremony gets. The challenge lives as long as a login
   * challenge and is spent by `verifyReauthAssertion`. Evaluates no factor, so it charges no attempt.
   */
  const reauthenticationOptions = async (
    userId: string,
    familyId: string
  ): Promise<{ challengeToken: string; options: PublicKeyCredentialRequestOptionsJSON }> => {
    const challengeToken = crypto.randomBytes(32).toString('hex');
    const created = await challengeQuery().create({
      data: {
        token: hashTrustToken(challengeToken),
        userId: Number(userId),
        purpose: 'reauth',
        familyId,
        attempts: 0,
        expiresAt: new Date(Date.now() + config().challengeTtl * 1000),
        consumedAt: null,
      },
    });

    try {
      const options = await authenticationOptions(challengeToken, {
        purpose: 'reauth',
        userId,
        familyId,
      });
      return { challengeToken, options };
    } catch (error) {
      // No ceremony can use it now: it would only wait for the sweep
      await challengeQuery().deleteMany({ where: { id: created.id } });
      throw error;
    }
  };

  /** A passkey step-up: the login ceremony's checks and attempt accounting, on a `reauth` challenge
   * of this user and login family. Throws on any failure, with the one generic message. */
  const verifyReauthAssertion = async (
    userId: string,
    familyId: string,
    challengeToken: string,
    assertion: AuthenticationResponseJSON
  ): Promise<void> => {
    await verifyAssertion(challengeToken, assertion, { purpose: 'reauth', userId, familyId });
  };

  const passkeyRegistrationOptions = async (
    userId: string
  ): Promise<PublicKeyCredentialCreationOptionsJSON> => {
    const user = await userQuery().findOne({ where: { id: userId } });
    if (!user) {
      throw new ValidationError('User not found');
    }

    // The cheap half of the cap: the browser is never prompted for a ceremony that cannot be
    // stored. The authoritative half is inside `registerPasskey`'s transaction.
    if ((await countRows(userId)) >= MAX_PASSKEYS_PER_USER) {
      throw new ValidationError(PASSKEY_CAP_MESSAGE);
    }

    const { rpId } = resolveWebauthnRp(strapi);

    const existing = (await query().findMany({
      where: owned(userId),
      select: ['credentialId', 'transports'],
    })) as Array<Pick<PasskeyRow, 'credentialId' | 'transports'>>;

    // One invalid base64url `credentialId` makes `generateRegistrationOptions` throw, bricking this
    // route for the user. Skipping costs only the browser's `InvalidStateError` de-dupe for that
    // authenticator.
    const excludeCredentials = existing
      .filter((row) => {
        if (isoBase64URL.isBase64URL(row.credentialId)) {
          return true;
        }
        strapi.log.error(
          `Passkey row for admin user ${userId} has a credentialId that is not valid base64url and was skipped when building excludeCredentials: ${row.credentialId}`
        );
        return false;
      })
      .map((row) => ({
        id: row.credentialId,
        transports: splitTransports(row.transports),
      }));

    const displayName =
      [user.firstname, user.lastname].filter(Boolean).join(' ').trim() || user.email;

    const userHandle = await ensureUserHandle(userId);

    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: rpId,
      // The stored random handle, not the database id: a discoverable credential returns it at
      // login, where `checkAssertion` compares it with the account's.
      userID: isoBase64URL.toBuffer(userHandle),
      userName: user.email,
      userDisplayName: displayName,
      // No AAGUID allow-list, no attestation policy. Under `none` many authenticators still report
      // their AAGUID, which is stored to name the authenticator model; some send zeros.
      attestationType: 'none',
      // What makes a second registration of the same authenticator fail in the browser with
      // `InvalidStateError` instead of creating a duplicate row.
      excludeCredentials,
      authenticatorSelection: {
        residentKey: 'preferred',
        // A hardware key with no PIN still works as a second factor: the password already
        // established who the user is.
        userVerification: 'preferred',
      },
    });

    // One pending registration per user; a new options call overwrites it, the way a new
    // enrolment replaces the pending TOTP factor.
    await ensureUserState(userId);
    await stateQuery().updateMany({
      where: { userId: Number(userId) },
      data: {
        passkeyRegistrationChallenge: options.challenge,
        passkeyRegistrationChallengeExpiresAt: new Date(
          Date.now() + PASSKEY_CEREMONY_TTL_SECONDS * 1000
        ),
      },
    });

    return options;
  };

  const registerPasskey = async (
    userId: string,
    name: string,
    registration: RegistrationResponseJSON
  ): Promise<Passkey> => {
    const state = await stateQuery().findOne({ where: { userId: Number(userId) } });

    // Redundant while the statement below binds `submitted` rather than the read value. It stays
    // because rebinding it to the read value turns a `null` column into `IS NULL`, and this would
    // then be the only thing between that edit and a replay.
    if (!state?.passkeyRegistrationChallenge) {
      throw new ValidationError(PASSKEY_REGISTRATION_FAILED);
    }

    const submitted = readCeremonyChallenge(registration);
    if (!submitted) {
      throw new ValidationError(PASSKEY_REGISTRATION_FAILED);
    }

    // Spent before anything is verified, so two submissions of the same ceremony cannot both land.
    // Bound as a non-null string, so a response signed over a different challenge matches nothing.
    // Nulls the expiry in the same statement as the challenge itself, so a spent ceremony never
    // leaves an expiry stamp behind for the next one to trip over.
    const { count: affected } = await stateQuery().updateMany({
      where: { userId: Number(userId), passkeyRegistrationChallenge: submitted },
      data: { passkeyRegistrationChallenge: null, passkeyRegistrationChallengeExpiresAt: null },
    });

    if (affected !== 1) {
      throw new ValidationError(PASSKEY_REGISTRATION_FAILED);
    }

    // Fails closed: without the NaN guard a hand-edited stamp is a ceremony that never expires.
    const expiresAt = new Date(state.passkeyRegistrationChallengeExpiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
      throw new ValidationError(PASSKEY_REGISTRATION_FAILED);
    }

    const { rpId, origins } = resolveWebauthnRp(strapi);

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: registration,
        // The value the consume matched on, not the pre-consume read: equal on every reachable path, but
        // this removes the divergence by construction.
        expectedChallenge: submitted,
        expectedOrigin: origins,
        expectedRPID: rpId,
        // `requireUserVerification` defaults to **true** in both of the library's verifiers, so
        // passing false is load-bearing, not decorative.
        requireUserVerification: false,
      });
    } catch (error) {
      // No cause in the response: every registration failure after the ceremony starts is one
      // message. The log is where the detail goes.
      strapi.log.warn(
        `A passkey registration could not be verified for admin user ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      throw new ValidationError(PASSKEY_REGISTRATION_FAILED);
    }

    const registrationInfo = verification.verified ? verification.registrationInfo : undefined;
    const credential = registrationInfo?.credential;
    if (!registrationInfo || !credential || credential.id.length > MAX_CREDENTIAL_ID_LENGTH) {
      throw new ValidationError(PASSKEY_REGISTRATION_FAILED);
    }

    const transports = credential.transports ?? registration.response?.transports ?? [];

    let created: PasskeyRow;
    try {
      created = await strapi.db.transaction(async () => {
        const row = (await query().create({
          data: {
            ...owned(userId),
            status: 'active',
            credentialId: credential.id,
            publicKey: isoBase64URL.fromBuffer(credential.publicKey),
            counter: credential.counter,
            transports: transports.length > 0 ? transports.join(',') : null,
            name,
            aaguid: registrationInfo.aaguid,
            deviceType: registrationInfo.credentialDeviceType,
            // The library derives the device type from the backup-eligible flag: a multi-device
            // credential is exactly a backup-eligible one
            backupEligible: registrationInfo.credentialDeviceType === 'multiDevice',
            backedUp: registrationInfo.credentialBackedUp,
            activatedAt: new Date(),
            lastUsedAt: null,
          },
        })) as PasskeyRow;

        // The authoritative half of the cap: recount and insert share this transaction, so a row that
        // commits since the pre-check rolls the insert back. `>` against the pre-check's `>=`, because
        // this runs *after* the insert. Not a concurrency guard -- that is the ceremony consume above.
        if ((await countRows(userId)) > MAX_PASSKEYS_PER_USER) {
          throw new ValidationError(PASSKEY_CAP_MESSAGE);
        }

        // In the transaction: the credential and the audit trail that explains it land or fail together.
        await recordEvent(userId, 'passkey_registered', { deviceName: name });

        return row;
      });
    } catch (error) {
      // Ours keeps its actionable message; anything else is a database error, above all the
      // unique-constraint violation on `credentialId`, which must not surface as a 500 naming the table.
      if (error instanceof ValidationError) {
        throw error;
      }
      strapi.log.warn(
        `A passkey could not be stored for admin user ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      throw new ValidationError(PASSKEY_REGISTRATION_FAILED);
    }

    notify(userId, 'passkey_registered');

    return toPublicPasskey(created);
  };

  /** Empty while the policy is off: the rows are kept, but not offered or accepted. */
  const listPasskeys = async (userId: string): Promise<Passkey[]> => {
    if (!(await settings()).enabled) {
      return [];
    }

    const rows = (await query().findMany({
      where: owned(userId),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })) as PasskeyRow[];

    return rows.map(toPublicPasskey);
  };

  /** Zero while the policy is off, for the same reason. The challenge's `factors.passkey` needs
   * this `> 0` *and* a usable relying party. */
  const countPasskeys = async (userId: string): Promise<number> => {
    if (!(await settings()).enabled) {
      return 0;
    }
    return countRows(userId);
  };

  /** The stored passkeys of one account, whatever the policy says: what an administrator sees, and
   * what the account keeps while the policy is off. */
  const countStoredPasskeys = (userId: string): Promise<number> => countRows(userId);

  /** No policy check: what turning the policy off would stop accepting, so it counts the rows
   * whatever the policy currently says. */
  const countAllPasskeys = async (): Promise<number> => query().count({ where: ALL_PASSKEYS });

  /** No policy check: removing a credential is never the dangerous direction. Removing the last
   * factor of the account is the caller's concern (`mfa.ts` wraps this). */
  const deletePasskey = async (
    userId: string,
    id: string,
    hooks: {
      /** First statement of the transaction: serialises this removal with the account's others. */
      lock?: () => Promise<void>;
      /** After the row is gone, inside the transaction: a throw here puts it back. */
      afterDelete?: () => Promise<void>;
    } = {}
  ): Promise<boolean> => {
    const deleted = await strapi.db.transaction(async () => {
      await hooks.lock?.();

      const row = (await query().findOne({
        where: { id, ...owned(userId) },
      })) as PasskeyRow | null;

      if (!row) {
        return false;
      }

      // Scoped by `userId` too: a check that lives only on the read survives only until a reorder.
      await query().deleteMany({ where: { id: row.id, ...owned(userId) } });
      await hooks.afterDelete?.();
      await recordEvent(userId, 'passkey_removed', { deviceName: row.name });
      return true;
    });

    // After the commit, so a removal that was rolled back announces nothing
    if (deleted) {
      notify(userId, 'passkey_removed');
    }
    return deleted;
  };

  /** Silent: the caller's own event (`disabled`, or the administrator handler) covers it. */
  const clearPasskeys = async (userId: string): Promise<number> => {
    const result = await query().deleteMany({ where: owned(userId) });
    return result?.count ?? 0;
  };

  const passkeySettings = (): Promise<PasskeySettings> => settings();

  /** Whether a ceremony can be attempted at all, without leaking why not: the refusal is already
   * logged where it happens, so this only swallows it into a boolean. Both callers compose it with
   * the organisation policy, so neither advertises a button a misconfigured deployment cannot
   * honour. */
  const passkeysConfigured = (): boolean => {
    try {
      resolveWebauthnRp(strapi);
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Boot-time discoverability for the one misconfiguration that hides the whole feature: without
   * this the refusal only reaches the log once somebody loads the admin, long after the operator
   * stopped watching the console. `warnOnce` keys it, so spending the once at boot deliberately
   * silences the later lazy callers. Silent when the organisation has passkeys off.
   */
  const warnIfPasskeysMisconfigured = async (): Promise<void> => {
    if (!(await settings()).enabled) {
      return;
    }

    passkeysConfigured();
  };

  return {
    passkeyRegistrationOptions,
    registerPasskey,
    listPasskeys,
    countPasskeys,
    countStoredPasskeys,
    countAllPasskeys,
    deletePasskey,
    clearPasskeys,
    authenticationOptions,
    verifyAssertion,
    reauthenticationOptions,
    verifyReauthAssertion,
    passkeySettings,
    passkeysConfigured,
    warnIfPasskeysMisconfigured,
  };
};
