import type { Core } from '@strapi/types';
import { parseClientMetadata } from '../utils/client-metadata';
import { sendOAuthError } from '../utils/oauth-errors';
import type { McpOAuthHandlerDependencies } from './types';

/**
 * POST /mcp/oauth/register — RFC 7591 dynamic client registration. Registration is open
 * (standard for MCP): a registered client grants nothing by itself, every grant still
 * requires an admin to authenticate and consent.
 */
export const createRegisterHandler =
  (deps: McpOAuthHandlerDependencies): Core.MiddlewareHandler =>
  async (ctx) => {
    const { clientStore } = deps;
    const body = ctx.request.body as Record<string, unknown> | undefined;

    ctx.set('Cache-Control', 'no-store');
    ctx.set('Pragma', 'no-cache');

    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return sendOAuthError(
        ctx,
        400,
        'invalid_client_metadata',
        'Request body must be a JSON object'
      );
    }

    const parsed = parseClientMetadata(body);

    if (!parsed.ok) {
      return sendOAuthError(ctx, 400, parsed.error, parsed.description);
    }

    // Lazy cleanup: open registration must not let abandoned registrations pile up.
    await clientStore.cleanupUnusedDynamicClients();

    const { client, clientSecret } = await clientStore.register({
      ...parsed.metadata,
      registrationSource: 'dynamic',
    });

    ctx.status = 201;
    ctx.body = {
      client_id: client.clientId,
      ...(clientSecret !== null
        ? { client_secret: clientSecret, client_secret_expires_at: 0 }
        : {}),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: client.tokenEndpointAuthMethod,
      grant_types: client.grantTypes,
      response_types: client.responseTypes,
      ...(client.name !== null ? { client_name: client.name } : {}),
      ...(client.scope !== null ? { scope: client.scope } : {}),
      ...(client.clientUri !== null ? { client_uri: client.clientUri } : {}),
      ...(client.logoUri !== null ? { logo_uri: client.logoUri } : {}),
    };
  };
