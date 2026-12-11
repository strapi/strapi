import type { Core } from '@strapi/types';
import type { McpOAuthConfiguration } from '../configuration';
import type { McpOAuthClientStore } from '../services/client-store';
import type { McpOAuthCodeStore } from '../services/code-store';
import type { ClientAssertionVerifier } from '../services/client-assertion';
import type { McpGrantSessionService } from '../services/grant-session';

export interface McpOAuthHandlerDependencies {
  strapi: Core.Strapi;
  config: McpOAuthConfiguration;
  clientStore: McpOAuthClientStore;
  codeStore: McpOAuthCodeStore;
  grantSessions: McpGrantSessionService;
  /** Verifies private_key_jwt assertions; set when client ID metadata documents are enabled. */
  clientAssertions?: ClientAssertionVerifier;
}
