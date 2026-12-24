/** The sign-in methods an administrator can turn on or off */
export type SignInMethod =
  'emailPassword' | 'username' | 'twoFactor' | 'magicLink' | 'emailOtp' | 'passkey';

/**
 * The settings an administrator changes while the application runs, kept in one document. What a
 * developer sets once is in `config/plugins.ts` instead (`ConfigSummary`, read-only).
 */
export interface EndUsersSettings {
  signUp: {
    enabled: boolean;
    /** Role `documentId`s. Empty means Authenticated. */
    defaultRoles: string[];
    requireEmailVerification: boolean;
    registrationFields: string[];
  };
  /** Where the user lands after the link in an email: a trusted origin or a relative path */
  redirects: {
    emailVerified: string | null;
    passwordReset: string | null;
    error: string | null;
  };
  /**
   * Changing the email address. A user whose current address was never verified is refused unless
   * this is on: nobody can approve the change from that mailbox, so a stolen session could move the
   * account to another address.
   */
  account: { allowUnverifiedEmailChange: boolean };
  passwords: { minLength: number; maxLength: number; requireMixedClasses: boolean };
  lockout: { enabled: boolean; maxAttempts: number; durationMinutes: number };
  methods: Record<SignInMethod, boolean>;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export type EndUsersSettingsPatch = DeepPartial<EndUsersSettings>;

/**
 * `config/plugins.ts`, read-only in the admin. Never carries a secret value: `secret` says only
 * whether one is set, and whether it is under 32 characters.
 */
export interface ConfigSummary {
  secret: { set: boolean; tooShort: boolean };
  trustedOrigins: string[];
  cookies: { crossSite: boolean; domain: string | null };
  session: {
    /** How long a session stays open without use */
    expiresIn: string;
    updateAge: string;
    /** The longest a session lasts from its first sign-in, however often it is used or rotated */
    maxSessionLifespan: string;
    cookieCache: string | false;
  };
  /** `window` (seconds) and `max` are Better Auth's defaults, 10 and 100, when not configured */
  rateLimit: { enabled: boolean; window: number; max: number; storage: 'database' | 'memory' };
  compat: {
    usersPermissions: boolean;
    legacyJwtUntil: string | null;
    refresh?: { enabled: boolean; httpOnly: boolean; cookieName: string };
    /** The provider ids that have a connect callback configured */
    connectProviders?: string[];
    /** How many requests used a legacy token, and when the last one did; `null` when not counted */
    legacyJwtHits?: { legacy: number; access: number; lastHitAt: string | null } | null;
  };
  /** The `migration` keys of `config/plugins.ts`: from Users & Permissions to this plugin */
  migration: {
    /** `null`: not set. `'check'`: only the check, nothing is changed */
    fromUsersPermissions: boolean | 'check' | null;
    duplicates: 'keep-oldest' | 'abort';
    registrationFields: string[] | null;
    rollback: boolean;
    cleanup: boolean;
  };
  explain: boolean;
  /**
   * Better Auth plugin ids, and the template keys the project sends from code. Providers from
   * config show on the Providers page.
   */
  auth: { plugins: string[]; senders: string[] };
}

export interface SettingsResponse {
  data: EndUsersSettings;
  meta: {
    installedMethods: string[];
    breachedCheckInstalled: boolean;
    config: ConfigSummary;
  };
}
