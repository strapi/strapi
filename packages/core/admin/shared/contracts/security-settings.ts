import type { errors } from '@strapi/utils';

/** `requiredRoles` lives in `admin::mfa-role-requirement`, not in the stored document, but is read
 * and written through the same endpoint. */
export type MfaEnforcementMode = 'off' | 'optional' | 'required';

export interface MfaEnforcement {
  mode: MfaEnforcementMode;
  graceDays: number;
}

export interface MfaEnforcementSettings extends MfaEnforcement {
  requiredRoles: string[];
}

export interface TrustedDeviceSettings {
  enabled: boolean;
  days: number;
}

/** Turning this off deletes every registered passkey, hence the credentials on that `PUT`. */
export interface PasskeySettings {
  enabled: boolean;
}

export interface SecuritySettings {
  mfa: MfaEnforcementSettings;
  trustedDevices: TrustedDeviceSettings;
  passkeys: PasskeySettings;
}

export declare namespace GetSecuritySettings {
  export interface Response {
    /** `mfaExemptRoles`: read-only, never sent back. The roles whose every holder is exempt from
     * two-factor authentication (locked to SSO), so the roles pages agree with the users list. */
    data: SecuritySettings & { mfaExemptRoles?: string[] };
    error?: errors.ApplicationError;
  }
}

/**
 * PUT /admin/security-settings - per object: a key present in the body replaces its object whole,
 * an absent one is untouched, a body with none is rejected. A change that relaxes protection spends
 * a step-up token for `security-settings.downgrade`, sent in the `X-Strapi-Reauth` header; any other
 * change needs none.
 */
export declare namespace UpdateSecuritySettings {
  export interface Request {
    body: {
      mfa?: MfaEnforcementSettings;
      trustedDevices?: TrustedDeviceSettings;
      passkeys?: PasskeySettings;
    };
    headers?: { 'X-Strapi-Reauth'?: string };
  }

  export interface Response {
    data: SecuritySettings;
    error?: errors.ApplicationError | errors.YupValidationError;
  }
}

/**
 * GET /security-settings/mfa-impact - how many active accounts a proposed enforcement would put on
 * the clock, and how many of them are already enrolled. Read before a raise is saved, so the
 * administrator sees the blast radius before committing to it.
 */
export declare namespace GetMfaImpact {
  export interface Request {
    query: {
      mode: MfaEnforcementMode;
      requiredRoles?: string[];
    };
  }
  export interface Response {
    data: {
      affected: number;
      enrolled: number;
    };
  }
}

/**
 * GET /security-settings/passkeys-impact - what turning passkeys off would affect. Read before the
 * off-transition is confirmed. Nothing is deleted: the passkeys are kept and stop being accepted.
 */
export declare namespace GetPasskeysImpact {
  export interface Response {
    data: {
      /** Stored passkeys across every administrator. */
      count: number;
      /** Accounts whose only factor is a passkey: they log in with a recovery code until they set
       * up an authenticator app, and enforcement gives them a grace period to do so. */
      passkeyOnlyUsers: number;
    };
  }
}
