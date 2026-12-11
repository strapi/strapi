import type { Context } from 'koa';
import jwt from 'jsonwebtoken';
import { CLIENT_ASSERTION_TYPE, type TokenEndpointAuthMethod } from '../constants';
import type { McpOAuthClient, McpOAuthClientStore } from '../services/client-store';
import type { ClientAssertionVerifier } from '../services/client-assertion';

export type ClientAuthenticationResult =
  | { authenticated: true; client: McpOAuthClient }
  | { authenticated: false; error: 'invalid_request' | 'invalid_client'; description: string };

const getBodyParam = (ctx: Context, name: string): string | undefined => {
  const body = ctx.request.body as Record<string, unknown> | undefined;
  const value = body?.[name];

  return typeof value === 'string' && value.length > 0 ? value : undefined;
};

/**
 * RFC 6749 §2.3.1: credentials in the Basic header are form-encoded before base64.
 */
const parseBasicCredentials = (
  ctx: Context
): { clientId: string; clientSecret: string } | null | 'malformed' => {
  const header = ctx.request.header.authorization;

  if (typeof header !== 'string' || !/^basic\s/i.test(header)) {
    return null;
  }

  const encoded = header.replace(/^basic\s+/i, '').trim();

  let decoded: string;
  try {
    decoded = Buffer.from(encoded, 'base64').toString('utf8');
  } catch {
    return 'malformed';
  }

  const separatorIndex = decoded.indexOf(':');

  if (separatorIndex <= 0) {
    return 'malformed';
  }

  try {
    return {
      clientId: decodeURIComponent(decoded.slice(0, separatorIndex)),
      clientSecret: decodeURIComponent(decoded.slice(separatorIndex + 1)),
    };
  } catch {
    return 'malformed';
  }
};

/**
 * Methods the client may authenticate with: all of a metadata document's accepted methods,
 * or the single method a stored client registered with.
 */
export const getAllowedAuthMethods = (client: McpOAuthClient): TokenEndpointAuthMethod[] =>
  client.tokenEndpointAuthMethods ?? [client.tokenEndpointAuthMethod];

const authenticationFailed: ClientAuthenticationResult = {
  authenticated: false,
  error: 'invalid_client',
  description: 'Client authentication failed',
};

/**
 * private_key_jwt (RFC 7523 §2.2): the client is identified by `client_id`, or by the
 * assertion's subject when `client_id` is omitted, and proves it with the signed assertion.
 */
const authenticateWithAssertion = async (
  ctx: Context,
  clientStore: McpOAuthClientStore,
  clientAssertions: ClientAssertionVerifier | undefined,
  logger: { warn(message: string): void } | undefined
): Promise<ClientAuthenticationResult> => {
  const assertion = getBodyParam(ctx, 'client_assertion');

  if (getBodyParam(ctx, 'client_assertion_type') !== CLIENT_ASSERTION_TYPE) {
    return {
      authenticated: false,
      error: 'invalid_client',
      description: 'Unsupported client_assertion_type',
    };
  }

  if (assertion === undefined) {
    return {
      authenticated: false,
      error: 'invalid_request',
      description: 'Missing client_assertion',
    };
  }

  const decoded = jwt.decode(assertion);
  const subject = typeof decoded === 'object' && decoded !== null ? decoded.sub : undefined;
  const clientId = getBodyParam(ctx, 'client_id') ?? subject;

  if (typeof clientId !== 'string') {
    return { authenticated: false, error: 'invalid_request', description: 'Missing client_id' };
  }

  const client = await clientStore.findByClientId(clientId);

  if (!client) {
    return { authenticated: false, error: 'invalid_client', description: 'Unknown client' };
  }

  if (!getAllowedAuthMethods(client).includes('private_key_jwt') || !clientAssertions) {
    return authenticationFailed;
  }

  const result = await clientAssertions.verify(client, assertion);

  if (!result.ok) {
    logger?.warn(`[MCP] Rejected client assertion from ${client.clientId}: ${result.reason}`);
    return authenticationFailed;
  }

  return { authenticated: true, client };
};

/**
 * Authenticates the OAuth client calling the token/revocation endpoint, supporting the
 * 'none' (public client), 'client_secret_basic', 'client_secret_post', and, for metadata
 * document clients, 'private_key_jwt' methods.
 */
export const authenticateClient = async (
  ctx: Context,
  clientStore: McpOAuthClientStore,
  {
    clientAssertions,
    logger,
  }: {
    clientAssertions?: ClientAssertionVerifier;
    logger?: { warn(message: string): void };
  } = {}
): Promise<ClientAuthenticationResult> => {
  const basic = parseBasicCredentials(ctx);

  if (
    getBodyParam(ctx, 'client_assertion') !== undefined ||
    getBodyParam(ctx, 'client_assertion_type') !== undefined
  ) {
    if (basic !== null) {
      // OAuth 2.1 §2.4: a client must not use more than one authentication method.
      return {
        authenticated: false,
        error: 'invalid_request',
        description: 'Use a single client authentication method',
      };
    }

    return authenticateWithAssertion(ctx, clientStore, clientAssertions, logger);
  }

  if (basic === 'malformed') {
    return {
      authenticated: false,
      error: 'invalid_client',
      description: 'Malformed Basic authorization header',
    };
  }

  const clientId = basic?.clientId ?? getBodyParam(ctx, 'client_id');
  const clientSecret = basic?.clientSecret ?? getBodyParam(ctx, 'client_secret');

  if (clientId === undefined) {
    return {
      authenticated: false,
      error: 'invalid_request',
      description: 'Missing client_id',
    };
  }

  const client = await clientStore.findByClientId(clientId);

  if (!client) {
    return {
      authenticated: false,
      error: 'invalid_client',
      description: 'Unknown client',
    };
  }

  if (getAllowedAuthMethods(client).includes('none')) {
    // Public client: identified by client_id alone.
    return { authenticated: true, client };
  }

  if (clientSecret === undefined || !clientStore.verifySecret(client, clientSecret)) {
    return {
      authenticated: false,
      error: 'invalid_client',
      description: 'Client authentication failed',
    };
  }

  return { authenticated: true, client };
};
