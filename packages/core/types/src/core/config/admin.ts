export interface ApiToken {
  salt: string;
}

export interface AuthSessions {
  options?: {
    algorithm?: string;
    [key: string]: unknown;
  };
  accessTokenLifespan?: number | undefined;
  maxRefreshTokenLifespan?: number;
  idleRefreshTokenLifespan?: number;
  maxSessionLifespan?: number;
  idleSessionLifespan?: number;
}

export interface AuthCookie {
  name?: string;
  secure?: boolean;
  domain?: string;
  path?: string;
  sameSite?: 'strict' | 'lax' | 'none' | boolean | null;
}

export interface AuthEvents {
  onConnectionSuccess?: (user: unknown, provider: string) => void | Promise<void>;
  onConnectionError?: (error: Error, provider: string) => void | Promise<void>;
}

export interface AuthProvider {
  [key: string]: unknown;
}

/** @experimental Behind the `unstableAdminMfa` future flag; may change without a major release. */
export interface MfaWindow {
  back: number;
  forward: number;
}

/**
 * Passkeys WebAuthn relying-party overrides. Both optional: the server derives them from
 * `admin.absoluteUrl`. `rpId` is **required** for any deployment whose `admin.absoluteUrl`
 * resolves to an IP literal -- the default production shape -- because an IP literal is not a
 * valid relying-party id. `origins` exists for one deployment served on several hostnames.
 *
 * @experimental Behind the `unstableAdminMfa` future flag; may change without a major release.
 */
export interface MfaWebauthn {
  rpId?: string;
  origins?: string[];
}

/**
 * `admin.auth.mfa`: admin two-factor authentication.
 *
 * @experimental Behind the `unstableAdminMfa` future flag; may change without a major release.
 */
export interface Mfa {
  enabled?: boolean;
  digits?: number;
  step?: number;
  window?: MfaWindow;
  challengeTtl?: number;
  maxChallengeAttempts?: number;
  maxUserAttempts?: number;
  userAttemptWindow?: number;
  recoveryCodeCount?: number;
  issuer?: string;
  webauthn?: MfaWebauthn;
  /**
   * Template for the best-effort "your two-factor settings changed" notification email. Same
   * shape `ForgotPassword.emailTemplate` should be -- a subject/text/html triple -- not the bare
   * `string` that field is actually typed as (a pre-existing inaccuracy, left alone here).
   * Optional because the built-in template (`config/email-templates/mfa-changed.ts`) is applied
   * as a call-site default (`strapi.config.get('admin.auth.mfa.emailTemplate', mfaChangedTemplate)`),
   * not merged into `MFA_DEFAULTS` -- this field only needs to exist so an operator's own
   * `config/admin.ts` can override it without a type error.
   */
  emailTemplate?: {
    subject: string;
    text: string;
    html: string;
  };
}

export interface Auth {
  secret: string;
  domain?: string;
  cookie?: AuthCookie;
  sessions?: AuthSessions;
  events?: AuthEvents;
  providers?: AuthProvider[];
  options?: {
    expiresIn?: string | number;
    [key: string]: unknown;
  };
  /** @experimental See {@link Mfa}. */
  mfa?: Mfa;
  registrationToken?: {
    /**
     * Lifetime of an admin invitation (registration) link. Accepts a number of seconds or a
     * shorthand string such as `'48h'` / `'7d'`. Defaults to `'7d'`.
     */
    expiresIn?: string | number;
  };
}

export interface TransferToken {
  salt?: string;
}

export interface Secrets {
  encryptionKey?: string;
}

export interface AuditLogs {
  enabled?: boolean;
  retentionDays?: number;
  exportMaxRows?: number;
  exportPartRows?: number;
}

export interface History {
  retentionDays?: number;
  contentApi?: {
    enabled?: boolean;
  };
}

export interface ForgotPassword {
  emailTemplate?: string;
  from?: string;
  replyTo?: string;
  /**
   * Lifetime of the reset-password token. Accepts a number of seconds or a
   * shorthand string such as `'15m'` / `'1h'`. Defaults to `'1h'`.
   */
  expiresIn?: string | number;
}

export interface RateLimit {
  enabled?: boolean;
  interval?: number;
  max?: number;
  delayAfter?: number;
  timeWait?: number;
  prefixKey?: string;
  whitelist?: string;
  store?: string;
}

export interface Transfer {
  token?: TransferToken;
}

export interface FirstPublisedAtField {
  /**
   * @deprecated Use `features.future.experimental_firstPublishedAt` in `config/features.ts` instead.
   */
  enabled: boolean;
}

export interface AdminLayoutModel {
  actions?: Record<string, string>;
}

export interface AdminLayout {
  [modelName: string]: AdminLayoutModel | undefined;
}

export interface Flags {
  nps?: boolean;
  promoteEE?: boolean;
  docLinks?: boolean;
}

export interface PreviewHandlerParams {
  documentId: string;
  locale?: string;
  status?: string;
  [key: string]: unknown;
}

export interface PreviewConfig {
  allowedOrigins?: string[];
  handler: (
    uid: string,
    params: PreviewHandlerParams
  ) => string | null | undefined | Promise<string | null | undefined>;
}

export interface Preview {
  enabled: boolean;
  config: PreviewConfig;
}

export interface Ai {
  enabled?: boolean;
}

export interface Admin {
  // required
  apiToken: ApiToken;
  auth: Auth;

  // optional - admin panel URL and legacy dev-server settings
  /**
   * Legacy option from when the admin panel ran on a separate webpack dev server
   * (pre–v5 admin build pipeline). Not read by Strapi v5.
   *
   * For split deployment, use `admin.url` with `server.url` and `serveAdminPanel: false`.
   * For the API listen address, use `server.host` / `server.port` in `config/server.ts`.
   */
  host?: string;
  /**
   * Legacy option from when the admin panel ran on a separate webpack dev server
   * (pre–v5 admin build pipeline). Not read by Strapi v5.
   *
   * For split deployment, use `admin.url` with `server.url` and `serveAdminPanel: false`.
   * For the API listen address, use `server.host` / `server.port` in `config/server.ts`.
   */
  port?: number;
  serveAdminPanel?: boolean;
  autoOpen?: boolean;
  watchIgnoreFiles?: string[];
  path?: string;
  absoluteUrl?: string;
  url?: string;

  // optional - features and security
  secrets?: Secrets;
  auditLogs?: AuditLogs;
  history?: History;
  preview?: Preview;
  ai?: Ai;
  forgotPassword?: ForgotPassword;
  rateLimit?: RateLimit;
  /**
   * @deprecated Use `features.future.experimental_firstPublishedAt` in `config/features.ts` instead.
   */
  firstPublishedAtField?: FirstPublisedAtField;
  flags?: Flags;
  transfer?: Transfer;
  /**
   * Override content-manager edit-view actions per model.
   *
   * Keys are content-type model names. Values map action names to `controller.action` handlers.
   */
  layout?: AdminLayout;
}
