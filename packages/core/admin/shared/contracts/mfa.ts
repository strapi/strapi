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
      /** False for an SSO-only administrator, whom `updateSettings` exempts from presenting credentials
       * to turn passkeys off -- so the UI must not route them into a dialog they cannot complete. */
      hasLocalPassword: boolean;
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

/** `secret`/`otpauthUri` are returned exactly once. */
export declare namespace Enrol {
  export interface Request {
    body: {
      password: string;
      /** Required when already enrolled; ignored on a fresh enrolment. */
      code?: string;
    };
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

/** The same re-authentication gate as /mfa/disable. */
export declare namespace RegenerateRecoveryCodes {
  export interface Request {
    body: {
      password: string;
      code: string;
    };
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

/** Evicts every *other* device. */
export declare namespace Disable {
  export interface Request {
    body: {
      password: string;
      code: string;
    };
  }
}

/**
 * POST /mfa/totp/remove - 204. Removes the authenticator app only; passkeys stay. When it is the
 * account's last factor this is `/mfa/disable`, including the `MFA_REQUIRED` refusal. Refused with
 * `MFA_TOTP_ONLY_USABLE_FACTOR` while the passkeys left behind could not be used to log in.
 */
export declare namespace RemoveTotp {
  export interface Request {
    body: {
      password: string;
      code: string;
    };
  }
}

/**
 * The acting administrator's own credentials, for the actions that lower another user's protection
 * (unlock, reset, removing their passkeys). `password` is required of an administrator who has one;
 * `code` (TOTP or recovery) too when they have a second factor. An SSO-only administrator sends
 * neither. A non-super-admin acting on a super admin gets 403 `MFA_SUPER_ADMIN_TARGET`.
 */
export declare namespace ActorReauth {
  export interface Request {
    body: { password?: string; code?: string };
  }
}

/** POST /mfa/users/:id/unlock - 204; 404 unknown user; 400 when not locked. No grace is stamped:
 * the user's next session starts a fresh window. Body: `ActorReauth`. */
export declare namespace UnlockUser {
  export interface Request {
    body: ActorReauth.Request['body'];
  }
  export interface Params {
    id: Data.ID;
  }
}

/** POST /mfa/users/:id/reset - 204 even for an account that was not enrolled; 404 unknown user.
 * `admin:reset-user-mfa` on the CLI does the same for when nobody can sign in at all. Body:
 * `ActorReauth`. */
export declare namespace ResetUser {
  export interface Request {
    body: ActorReauth.Request['body'];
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

/** Shared with the client so it can stop offering "Add a passkey" rather than spend a password
 * and a live code on a guaranteed rejection. */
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
 * POST /mfa/passkeys/options - costs the current password *and* a live second factor. Typed from
 * `@simplewebauthn/browser`, not `/server`, which this shared file must not pull in at runtime.
 */
export declare namespace PasskeyRegistrationOptions {
  export interface Request {
    body: {
      password: string;
      code: string;
    };
  }

  export interface Response {
    data: PublicKeyCredentialCreationOptionsJSON;
  }
}

/** No password or code: the options route already authorised this single-use ceremony. */
export declare namespace RegisterPasskey {
  export interface Request {
    body: {
      name: string;
      registration: RegistrationResponseJSON;
    };
  }

  export interface Response {
    data: Passkey;
  }
}

/**
 * POST /mfa/passkeys/remove - 204, or 404 when the row is not theirs.
 *
 * Costs the same password and live code that registering one does: a session-only attacker could
 * otherwise destroy every hardware key the holder owns, one request at a time. Removing the last
 * factor of the account is `/mfa/disable`, including the `MFA_REQUIRED` refusal. A POST rather
 * than a DELETE because of that body: the admin fetch client sends none on a DELETE.
 *
 * The id is in the body too. `admin::rateLimit` keys partly on `ctx.request.path`, so an `:id`
 * segment would give the caller a fresh bucket per id -- and the password is verified before
 * ownership is known, which would leave the password half with no bound at all.
 */
export declare namespace DeletePasskey {
  export interface Request {
    body: {
      id: string;
      password: string;
      code: string;
    };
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

/** POST /mfa/users/:id/passkeys/remove - 204. Works while the policy is off. When the passkeys were
 * the user's last factor, their recovery codes and trusted devices go too. Body: `ActorReauth`. */
export declare namespace DeleteUserPasskeys {
  export interface Request {
    body: ActorReauth.Request['body'];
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
