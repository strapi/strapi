import type { Core } from '@strapi/types';
import {
  CLIENT_ASSERTION_SIGNING_ALGS,
  SUPPORTED_GRANT_TYPES,
  SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS,
} from '../constants';
import type { McpOAuthHandlerDependencies } from './types';

/**
 * RFC 9728 protected resource metadata.
 */
export const createProtectedResourceMetadataHandler =
  (deps: McpOAuthHandlerDependencies): Core.MiddlewareHandler =>
  (ctx) => {
    const { config } = deps;

    ctx.body = {
      resource: config.resource,
      authorization_servers: [config.issuer],
      bearer_methods_supported: ['header'],
    };
  };

/**
 * RFC 8414 authorization server metadata.
 */
export const createAuthorizationServerMetadataHandler =
  (deps: McpOAuthHandlerDependencies): Core.MiddlewareHandler =>
  (ctx) => {
    const { config } = deps;

    ctx.body = {
      issuer: config.issuer,
      authorization_endpoint: config.authorizationEndpoint,
      token_endpoint: config.tokenEndpoint,
      ...(config.isDynamicClientRegistrationEnabled()
        ? { registration_endpoint: config.registrationEndpoint }
        : {}),
      ...(config.isClientIdMetadataDocumentEnabled()
        ? { client_id_metadata_document_supported: true }
        : {}),
      revocation_endpoint: config.revocationEndpoint,
      response_types_supported: ['code'],
      grant_types_supported: [...SUPPORTED_GRANT_TYPES],
      code_challenge_methods_supported: ['S256'],
      // private_key_jwt is accepted from client ID metadata document clients only.
      ...(config.isClientIdMetadataDocumentEnabled()
        ? {
            token_endpoint_auth_methods_supported: [
              ...SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS,
              'private_key_jwt',
            ],
            token_endpoint_auth_signing_alg_values_supported: [...CLIENT_ASSERTION_SIGNING_ALGS],
          }
        : { token_endpoint_auth_methods_supported: [...SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS] }),
      // RFC 9207: the consent redirect always carries `iss`, and a server that sends it
      // must say so here, so clients know to reject a response without it.
      authorization_response_iss_parameter_supported: true,
    };
  };
