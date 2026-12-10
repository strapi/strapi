import {
  SUPPORTED_GRANT_TYPES,
  SUPPORTED_RESPONSE_TYPES,
  SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS,
  type TokenEndpointAuthMethod,
} from '../constants';
import { isAllowedRedirectUri } from './redirect-uri';

const MAX_REDIRECT_URIS = 10;

const isHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
};

const getOptionalString = (
  body: Record<string, unknown>,
  name: string,
  maxLength: number
): string | undefined | null => {
  const value = body[name];

  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    return null;
  }

  return value;
};

export type RegistrationMetadata = {
  redirectUris: string[];
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  name?: string;
  clientUri?: string;
  logoUri?: string;
  scope?: string;
};

export type MetadataResult =
  | { ok: true; metadata: RegistrationMetadata }
  | { ok: false; error: 'invalid_redirect_uri' | 'invalid_client_metadata'; description: string };

const invalidMetadata = (description: string): MetadataResult => ({
  ok: false,
  error: 'invalid_client_metadata',
  description,
});

const parseRedirectUris = (value: unknown): string[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REDIRECT_URIS) {
    return null;
  }

  return value.every((uri) => isAllowedRedirectUri(uri)) ? (value as string[]) : null;
};

const isSupportedGrantTypeList = (value: unknown): boolean =>
  value === undefined ||
  (Array.isArray(value) &&
    value.length > 0 &&
    value.every((type) => (SUPPORTED_GRANT_TYPES as readonly string[]).includes(type)));

const isSupportedResponseTypeList = (value: unknown): boolean =>
  value === undefined ||
  (Array.isArray(value) &&
    value.every((type) => (SUPPORTED_RESPONSE_TYPES as readonly string[]).includes(type)));

/**
 * Validates RFC 7591 client metadata, shared by dynamic client registration and client ID
 * metadata documents. `defaultAuthMethod` applies when `token_endpoint_auth_method` is absent:
 * RFC 7591 defaults to client_secret_basic, a metadata document client is always public.
 */
export const parseClientMetadata = (
  body: Record<string, unknown>,
  {
    defaultAuthMethod = 'client_secret_basic',
  }: { defaultAuthMethod?: TokenEndpointAuthMethod } = {}
): MetadataResult => {
  const redirectUris = parseRedirectUris(body.redirect_uris);

  if (redirectUris === null) {
    return {
      ok: false,
      error: 'invalid_redirect_uri',
      description: `redirect_uris must contain 1-${MAX_REDIRECT_URIS} allowed redirect URIs (https, loopback http, or a safe custom scheme; no fragments)`,
    };
  }

  const tokenEndpointAuthMethod = body.token_endpoint_auth_method ?? defaultAuthMethod;

  if (
    !SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS.includes(
      tokenEndpointAuthMethod as TokenEndpointAuthMethod
    )
  ) {
    return invalidMetadata('Unsupported token_endpoint_auth_method');
  }

  if (!isSupportedGrantTypeList(body.grant_types)) {
    return invalidMetadata('grant_types may only contain authorization_code and refresh_token');
  }

  if (!isSupportedResponseTypeList(body.response_types)) {
    return invalidMetadata('response_types may only contain code');
  }

  // 255: the client name is stored in a varchar(255) column.
  const name = getOptionalString(body, 'client_name', 255);
  const clientUri = getOptionalString(body, 'client_uri', 2000);
  const logoUri = getOptionalString(body, 'logo_uri', 2000);
  const scope = getOptionalString(body, 'scope', 512);

  if (name === null || clientUri === null || logoUri === null || scope === null) {
    return invalidMetadata('Invalid client metadata value');
  }

  if (clientUri !== undefined && !isHttpUrl(clientUri)) {
    return invalidMetadata('client_uri must be an http(s) URL');
  }

  if (logoUri !== undefined && !isHttpUrl(logoUri)) {
    return invalidMetadata('logo_uri must be an http(s) URL');
  }

  return {
    ok: true,
    metadata: {
      redirectUris,
      tokenEndpointAuthMethod: tokenEndpointAuthMethod as TokenEndpointAuthMethod,
      ...(name !== undefined ? { name } : {}),
      ...(clientUri !== undefined ? { clientUri } : {}),
      ...(logoUri !== undefined ? { logoUri } : {}),
      ...(scope !== undefined ? { scope } : {}),
    },
  };
};
