/**
 * Session manager origin under which MCP OAuth grants are stored.
 */
export const MCP_SESSION_ORIGIN = 'mcp';

export const MCP_OAUTH_CLIENT_UID = 'admin::mcp-oauth-client';
export const MCP_OAUTH_CODE_UID = 'admin::mcp-oauth-authorization-code';

export const OAUTH_PATHS = {
  authorize: '/mcp/oauth/authorize',
  token: '/mcp/oauth/token',
  register: '/mcp/oauth/register',
  revoke: '/mcp/oauth/revoke',
  protectedResourceMetadata: '/.well-known/oauth-protected-resource',
  authorizationServerMetadata: '/.well-known/oauth-authorization-server',
  /**
   * OpenID Connect discovery path. It serves the same RFC 8414 document: the MCP spec lists
   * it as a fallback discovery path, and some clients only probe this one.
   */
  openIdConfiguration: '/.well-known/openid-configuration',
} as const;

/**
 * Admin-router paths (served under the admin prefix) used by the consent screen.
 */
export const CONSENT_ADMIN_PATHS = {
  authorizationRequest: '/mcp/oauth/authorization-request',
  consent: '/mcp/oauth/consent',
} as const;

/**
 * Path of the consent page inside the admin SPA, appended to `admin.absoluteUrl`.
 */
export const CONSENT_PAGE_PATH = '/mcp/oauth/consent';

export const SUPPORTED_GRANT_TYPES = ['authorization_code', 'refresh_token'] as const;
export const SUPPORTED_RESPONSE_TYPES = ['code'] as const;
export const SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS = [
  'none',
  'client_secret_basic',
  'client_secret_post',
] as const;

/**
 * Methods a client ID metadata document client may use. Shared secrets are impossible for
 * them (the document is public), so it is a public client or one that signs a client
 * assertion with a key published at its `jwks_uri` (RFC 7523, used by ChatGPT).
 */
export const METADATA_DOCUMENT_TOKEN_ENDPOINT_AUTH_METHODS = ['none', 'private_key_jwt'] as const;

export type TokenEndpointAuthMethod =
  | (typeof SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS)[number]
  | (typeof METADATA_DOCUMENT_TOKEN_ENDPOINT_AUTH_METHODS)[number];

/** RFC 7523 §2.2 client assertion type. */
export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

/** Asymmetric algorithms accepted for client assertions: never HMAC or "none". */
export const CLIENT_ASSERTION_SIGNING_ALGS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
] as const;
