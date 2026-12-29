import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import type { Data } from '@strapi/types';
import type { LoginMfa } from './authentication';

/** Never carries the secret, an otpauth URI or a recovery code. */
export declare namespace Me {
  export interface Response {
    data: {
      enabled: boolean;
      enabledAt: string | null;
      recoveryCodesRemaining: number;
      codesAcknowledged: boolean;
      required: boolean;
      graceUntil: string | null;
      trustedDevicesEnabled: boolean;
      passkeysEnabled: boolean;
      /** False for an administrator who signs in only through an identity provider. */
      hasLocalPassword: boolean;
      /**
       * How this account can obtain a step-up token from `POST /mfa/reauth` right now, in the order
       * the UI should offer them. An enrolled account steps up with a second factor only; one with
       * no factor and a local password with the password; one with neither with `recent-login`
       * while its login is recent. Empty for an SSO-only account whose login is too old: it signs
       * in again.
       */
      reauthMethods: ReauthMethod[];
      /** Until when `recent-login` is accepted for this login, for an account that has no other
       * method; null otherwise. */
      recentLoginUntil: string | null;
      /**
       * The account's factors. `enabled` is "has at least one active factor"; this says which.
       * `passkeys` counts the stored passkeys whatever the policy says, and `passkeysUsable` says
       * whether they are accepted now (the policy is on and the deployment can run a ceremony).
       */
      factors: MfaFactorsState;
    };
  }
}

/** Which factors an account holds. Recovery codes are a fallback, not a factor. */
export interface MfaFactorsState {
  /** The active authenticator app, or null when there is none. */
  totp: { enabledAt: string | null } | null;
  passkeys: number;
  passkeysUsable: boolean;
}

/* -------------------------------------------------------------------------------------------------
 * Step-up re-authentication
 * -----------------------------------------------------------------------------------------------*/

/**
 * The request header that carries a step-up token from `POST /mfa/reauth` to the one request it
 * authorises. A deployment that serves the admin from another origin and lists its own
 * `strapi::cors` `headers` must include it.
 */
export const REAUTH_HEADER = 'X-Strapi-Reauth';

/** How long a step-up token lives, in seconds. */
export const STEP_UP_TTL_SECONDS = 90;

/** How long after it began a login counts as recent, in seconds: an account with no local password
 * and no second factor can step up only within this window. */
export const RECENT_LOGIN_SECONDS = 300;

/**
 * Every action a step-up token can authorise. A token is bound to one of these, to the user and the
 * login family that obtained it, and, for an action on another user, to that user.
 */
export const STEP_UP_ACTIONS = [
  'mfa.enrol',
  'mfa.recovery-codes.regenerate',
  'mfa.disable',
  'mfa.totp.remove',
  'mfa.passkeys.add',
  'mfa.passkeys.remove',
  'mfa.users.unlock',
  'mfa.users.reset',
  'mfa.users.passkeys.remove',
  'security-settings.downgrade',
  'users.me.credentials',
  'users.credentials',
  // Creating a user takes no subject: the user has no id until it is created. Its own action
  // keeps a creation token from being spent on an existing user's credentials, and the reverse.
  'users.create',
  'sso.providers.options.update',
] as const;

export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];

/** The actions on another user: their token names that user as `subjectId`. The others take none. */
export const SUBJECT_STEP_UP_ACTIONS: readonly StepUpAction[] = [
  'mfa.users.unlock',
  'mfa.users.reset',
  'mfa.users.passkeys.remove',
  'users.credentials',
];

/** The ways to obtain a step-up token. See `Me.Response['data']['reauthMethods']`. */
export type ReauthMethod = 'totp' | 'recovery' | 'passkey' | 'password' | 'recent-login';

/** The header of a request that consumes a step-up token. */
export interface StepUpHeaders {
  'X-Strapi-Reauth': string;
}

/**
 * POST /mfa/reauth/options - the WebAuthn options of a passkey step-up. `challengeToken` goes back
 * with the assertion to `POST /mfa/reauth`. Belongs to the caller's login and expires with the
 * login challenge's lifetime.
 */
export declare namespace ReauthOptions {
  export interface Request {
    body: Record<string, never>;
  }

  export interface Response {
    data: {
      challengeToken: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    };
  }
}

type ReauthCredential =
  | { method: 'totp' | 'recovery'; code: string }
  | { method: 'password'; password: string }
  | { method: 'passkey'; challengeToken: string; assertion: AuthenticationResponseJSON }
  | { method: 'recent-login' };

/**
 * POST /mfa/reauth - a single-use step-up token for `action`, valid for `expiresIn` seconds. Send
 * it in the `X-Strapi-Reauth` header of the request it authorises. `subjectId` is required for, and
 * only accepted with, the `SUBJECT_STEP_UP_ACTIONS`.
 *
 * Refused with 400 `MFA_REAUTH_METHOD_NOT_ALLOWED` for a method `reauthMethods` does not offer, 400
 * `MFA_INVALID_CODE` for a wrong code, and 403 `MFA_REAUTH_STALE_LOGIN` for `recent-login` once the
 * login is too old. Never available to an admin API token.
 */
export declare namespace Reauth {
  export interface Request {
    body: { action: StepUpAction; subjectId?: Data.ID } & ReauthCredential;
  }

  export interface Response {
    data: {
      reauthToken: string;
      expiresIn: number;
    };
  }
}

/**
 * POST /mfa/enrol - step-up `mfa.enrol`. `secret`/`otpauthUri` are returned exactly once. An
 * account with no factor steps up with its password; replacing the authenticator, or adding one
 * beside a passkey, takes a second factor.
 */
export declare namespace Enrol {
  export interface Request {
    body: Record<string, never>;
    headers: StepUpHeaders;
  }

  export interface Response {
    data: {
      secret: string;
      otpauthUri: string;
    };
  }
}

/** The recovery codes minted here are returned exactly once. */
export declare namespace VerifyEnrolment {
  export interface Request {
    body: {
      code: string;
    };
  }

  export interface Response {
    data: {
      recoveryCodes: string[];
      replaced: boolean;
    };
  }
}

/** POST /mfa/recovery-codes - step-up `mfa.recovery-codes.regenerate`. */
export declare namespace RegenerateRecoveryCodes {
  export interface Request {
    body: Record<string, never>;
    headers: StepUpHeaders;
  }

  export interface Response {
    data: {
      recoveryCodes: string[];
    };
  }
}

export declare namespace AcknowledgeRecoveryCodes {
  export interface Request {
    body?: {};
  }
}

/** POST /mfa/disable - step-up `mfa.disable`. Evicts every *other* device. */
export declare namespace Disable {
  export interface Request {
    body: Record<string, never>;
    headers: StepUpHeaders;
  }
}

/**
 * POST /mfa/totp/remove - 204, step-up `mfa.totp.remove`. Removes the authenticator app only;
 * passkeys stay. When it is the account's last factor this is `/mfa/disable`, including the
 * `MFA_REQUIRED` refusal. Refused with `MFA_TOTP_ONLY_USABLE_FACTOR` while the passkeys left behind
 * could not be used to log in.
 */
export declare namespace RemoveTotp {
  export interface Request {
    body: Record<string, never>;
    headers: StepUpHeaders;
  }
}

/** POST /mfa/users/:id/unlock - 204, step-up `mfa.users.unlock` with `subjectId` the user; 404
 * unknown user; 400 when not locked. No grace is stamped: the user's next session starts a fresh
 * window. A non-super-admin acting on a super admin gets 403 `MFA_SUPER_ADMIN_TARGET`. */
export declare namespace UnlockUser {
  export interface Request {
    body: Record<string, never>;
    headers: StepUpHeaders;
  }
  export interface Params {
    id: Data.ID;
  }
}

/** POST /mfa/users/:id/reset - 204 even for an account that was not enrolled, step-up
 * `mfa.users.reset` with `subjectId` the user; 404 unknown user. `admin:reset-user-mfa` on the CLI
 * does the same for when nobody can sign in at all. */
export declare namespace ResetUser {
  export interface Request {
    body: Record<string, never>;
    headers: StepUpHeaders;
  }
  export interface Params {
    id: Data.ID;
  }
}

/** Never carries the token or its hash. `current` means this row is the browser making the
 * request. */
export interface TrustedDevice {
  id: string;
  deviceName: string | null;
  createdAt: string;
  /** The *effective* expiry: min(stored expiry, createdAt + the current `days` setting). */
  expiresAt: string;
  lastUsedAt: string | null;
  current: boolean;
}

/** GET /mfa/trusted-devices - current first, then newest. */
export declare namespace ListTrustedDevices {
  export interface Response {
    data: TrustedDevice[];
  }
}

/** DELETE /mfa/trusted-devices/:id - 204, or 404 when the row is not the caller's. Without `:id`
 * it revokes every one. Either clears the trust cookie when it covers the current browser. */
export declare namespace RevokeTrustedDevice {
  export interface Params {
    id: string;
  }
}

/** The same rows without `current`. */
export declare namespace ListUserTrustedDevices {
  export interface Params {
    id: Data.ID;
  }
  export interface Response {
    data: Array<Omit<TrustedDevice, 'current'>>;
  }
}

export declare namespace RevokeUserTrustedDevices {
  export interface Params {
    id: Data.ID;
  }
}

/** Shared with the client so it can stop offering "Add a passkey" rather than spend a step-up on
 * a guaranteed rejection. */
export const MAX_PASSKEYS_PER_USER = 10;

/** `publicKey`, `counter`, `credentialId` and `transports` never leave the server. */
export interface Passkey {
  id: string;
  /** There is no rename route. */
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** GET /mfa/passkeys - empty while the policy is off. The rows are kept: `/mfa/me` counts them. */
export declare namespace ListPasskeys {
  export interface Response {
    data: Passkey[];
  }
}

/**
 * POST /mfa/passkeys/options - checks a step-up `mfa.passkeys.add` without spending it, so a
 * cancelled browser prompt can be retried with the same token. `POST /mfa/passkeys` spends it.
 * Typed from `@simplewebauthn/browser`, not `/server`, which this shared file must not pull in at
 * runtime.
 */
export declare namespace PasskeyRegistrationOptions {
  export interface Request {
    body: Record<string, never>;
    headers: StepUpHeaders;
  }

  export interface Response {
    data: PublicKeyCredentialCreationOptionsJSON;
  }
}

/** POST /mfa/passkeys - spends the step-up `mfa.passkeys.add` the options route checked. */
export declare namespace RegisterPasskey {
  export interface Request {
    body: {
      name: string;
      registration: RegistrationResponseJSON;
    };
    headers: StepUpHeaders;
  }

  export interface Response {
    data: Passkey;
  }
}

/**
 * POST /mfa/passkeys/remove - 204, or 404 when the row is not theirs. Step-up
 * `mfa.passkeys.remove`, as registering one takes a step-up: a session alone could otherwise remove
 * every hardware key the holder owns. Removing the last factor of the account is `/mfa/disable`,
 * including the `MFA_REQUIRED` refusal.
 */
export declare namespace DeletePasskey {
  export interface Request {
    body: {
      id: string;
    };
    headers: StepUpHeaders;
  }
}

/** GET /mfa/users/:id/passkeys - a count of the stored passkeys, whatever the policy says; never an
 * inventory of somebody's hardware. */
export declare namespace ListUserPasskeys {
  export interface Params {
    id: Data.ID;
  }
  export interface Response {
    data: {
      count: number;
    };
  }
}

/** POST /mfa/users/:id/passkeys/remove - 204, step-up `mfa.users.passkeys.remove` with `subjectId`
 * the user. Works while the policy is off. When the passkeys were the user's last factor, their
 * recovery codes and trusted devices go too. */
export declare namespace DeleteUserPasskeys {
  export interface Request {
    body: Record<string, never>;
    headers: StepUpHeaders;
  }
  export interface Params {
    id: Data.ID;
  }
}

/**
 * POST /admin/login/mfa/webauthn/options - unauthenticated; the challenge token is the only
 * credential. Charges no attempt, because it evaluates no factor.
 */
export declare namespace MfaWebauthnOptions {
  export interface Request {
    body: {
      challengeToken: string;
    };
  }

  export interface Response {
    data: PublicKeyCredentialRequestOptionsJSON;
  }
}

/**
 * POST /admin/login/mfa/webauthn - `issueSession` reads `deviceId` and `rememberMe` from the body,
 * so omitting them loses the caller's "remember me" and leaves a trusted row's `deviceId` null.
 */
export declare namespace MfaWebauthnLogin {
  export interface Request {
    body: {
      challengeToken: string;
      assertion: AuthenticationResponseJSON;
      trustDevice?: boolean;
      deviceId?: string;
      rememberMe?: boolean;
    };
  }

  export type Response = LoginMfa.Response;
}

/** Declared here, not on the server: the server writes these rows and the client renders them. */
export type MfaEventType =
  | 'enabled'
  | 'disabled'
  | 'reset'
  | 'challenge_failed'
  | 'recovery_code_used'
  | 'recovery_codes_issued'
  | 'recovery_codes_regenerated'
  | 'grace_started'
  | 'locked'
  | 'unlocked'
  | 'authenticator_replaced'
  | 'authenticator_removed'
  | 'device_trusted'
  | 'device_trust_revoked'
  | 'passkey_registered'
  | 'passkey_removed';

/** Announced on the hub for EE audit logging, but never written as a row: a notice on every *use*
 * of a factor would bury the ones that report a change to it. */
export type MfaAuditOnlyNotice = 'trusted_device_used' | 'passkey_used';

/** `recovery_codes_issued` is a row type but not a notice: it is the acknowledgement marker, whose
 * `seenAt` means "the user saved these codes", and it is also written on enrolment, where a notice
 * would only repeat what the user just did. A regeneration is announced by its own row,
 * `recovery_codes_regenerated`, so marking that notice seen can never acknowledge the codes. An
 * `Exclude` rather than a second list, so a new row type cannot leave the feed's type behind. */
export type MfaNoticeType = Exclude<MfaEventType, 'recovery_codes_issued'>;

export interface MfaEventNotice {
  id: Data.ID;
  type: MfaNoticeType;
  metadata: Record<string, unknown>;
  createdAt: string;
  seenAt: string | null;
}

export declare namespace Notices {
  export interface Response {
    data: MfaEventNotice[];
  }
}

/**
 * One row of the profile's "Recent security events": the newest events on the account, seen or
 * not, including the ones the caller's own login caused (a recovery-code login, a passkey added),
 * which the notices feed leaves out.
 */
export interface MfaRecentEvent extends MfaEventNotice {
  /** True only for what `Notices` would return: unseen, and not caused by the caller's login. */
  isNew: boolean;
  /** Whether `MarkNoticesSeen` would clear this row for the caller's login. Narrower than `isNew`:
   * while an older login is live, a login cannot clear events from before it began. "Mark all as
   * seen" is offered only while some row has it. */
  canMarkSeen: boolean;
}

/** GET /mfa/events */
export declare namespace RecentEvents {
  export interface Response {
    data: MfaRecentEvent[];
  }
}

/** POST /mfa/notices/seen - an absent `ids` marks every unseen notice; a present one is scoped to
 * those ids, and always to rows the caller owns. */
export declare namespace MarkNoticesSeen {
  export interface Request {
    body: {
      // Narrower than `Data.ID`: the validator is `yup.number().integer()`, so a string id would
      // typecheck here and always 400 at runtime.
      ids?: number[];
    };
  }
}
