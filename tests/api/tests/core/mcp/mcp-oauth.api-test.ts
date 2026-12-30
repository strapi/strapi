import crypto from 'node:crypto';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldConfig,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, request, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { createMcpClient, parseMcpResponse } from './utils/mcp-client';

/** Registered by `server/mcp-test-tool.js`, behind `admin::webhooks.read`. */
const TEST_TOOL_NAME = 'mcp-refresh-test-tool';
const REDIRECT_URI = 'http://127.0.0.1:33418/callback';

type GrantTokens = {
  access_token: string;
  refresh_token: string;
};

describe('MCP OAuth authentication (api)', () => {
  let ctx: TestApp;
  let rq: Awaited<ReturnType<typeof createAdminClient>>;
  let mcp: ReturnType<typeof createMcpClient>;
  let clientId: string;
  let rpcId = 0;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'mcp-oauth',
      scaffold(app) {
        scaffoldConfig(app, 'features', { future: { adminTokens: true } });
        // Dynamic client registration is off by default; this suite registers its client with it.
        scaffoldConfig(app, 'server', {
          mcp: { enabled: true, oauth: { enabled: true, dynamicClientRegistration: true } },
        });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
        scaffoldServerScript(app, path.join(__dirname, 'server/mcp-test-tool.js'));
      },
    });

    // A real login: the consent endpoint needs the admin session behind the access token.
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    mcp = createMcpClient(ctx.server, 'strapi-mcp-oauth-api-test');

    // One shared public client for the whole suite (the register endpoint is rate limited).
    const res = await request(ctx.server, '/mcp/oauth/register', {
      method: 'POST',
      body: {
        client_name: 'MCP OAuth API test client',
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'none',
      },
    });

    expect(res.status).toBe(201);
    expect(res.body.client_secret).toBeUndefined();
    clientId = res.body.client_id;
  });

  afterAll(stopAllServers);

  const makePkcePair = () => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

    return { verifier, challenge };
  };

  const authorize = async (
    challenge: string,
    { state = 'test-state', ...overrides }: Record<string, string | undefined> = {}
  ) => {
    return request(ctx.server, '/mcp/oauth/authorize', {
      method: 'GET',
      query: {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        ...overrides,
      },
    });
  };

  const getTicket = async (challenge: string): Promise<string> => {
    const res = await authorize(challenge);

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') as string);
    expect(location.pathname).toBe('/admin/mcp/oauth/consent');

    const ticket = location.searchParams.get('ticket');
    expect(ticket).toEqual(expect.any(String));

    return ticket as string;
  };

  const approve = async (ticket: string): Promise<string> => {
    const res = await rq.post('/admin/mcp/oauth/consent', {
      body: { ticket, decision: 'approve' },
    });

    expect(res.status).toBe(200);

    const redirectTo = new URL(res.body.data.redirectTo);
    expect(`${redirectTo.origin}${redirectTo.pathname}`).toBe(REDIRECT_URI);
    expect(redirectTo.searchParams.get('state')).toBe('test-state');
    expect(redirectTo.searchParams.get('iss')).toEqual(expect.any(String));

    const code = redirectTo.searchParams.get('code');
    expect(code).toEqual(expect.any(String));

    return code as string;
  };

  const exchangeCode = async (code: string, verifier: string) => {
    return request(ctx.server, '/mcp/oauth/token', {
      method: 'POST',
      body: {
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      },
    });
  };

  /** Runs the whole authorization code + PKCE flow and returns the issued tokens. */
  const obtainGrant = async (): Promise<GrantTokens> => {
    const { verifier, challenge } = makePkcePair();
    const ticket = await getTicket(challenge);
    const code = await approve(ticket);

    const res = await exchangeCode(code, verifier);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      access_token: expect.any(String),
      token_type: 'Bearer',
      expires_in: expect.any(Number),
      refresh_token: expect.any(String),
    });

    return res.body;
  };

  const refresh = async (refreshToken: string) => {
    return request(ctx.server, '/mcp/oauth/token', {
      method: 'POST',
      body: {
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
      },
    });
  };

  const mcpRpc = async (accessToken: string | undefined, method: string) => {
    rpcId += 1;

    return request(ctx.server, '/mcp', {
      method: 'POST',
      token: accessToken,
      headers: { Accept: 'application/json, text/event-stream' },
      body: { jsonrpc: '2.0', id: rpcId, method },
    });
  };

  const listTools = (accessToken: string): Promise<string[]> => mcp.listToolNames(accessToken);

  describe('discovery', () => {
    test('serves the protected resource metadata', async () => {
      for (const url of [
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-protected-resource/mcp',
      ]) {
        const res = await request(ctx.server, url);

        expect(res.status).toBe(200);
        expect(res.body.resource).toMatch(/\/mcp$/);
        expect(res.body.authorization_servers).toHaveLength(1);
        expect(res.body.bearer_methods_supported).toEqual(['header']);
      }
    });

    test('serves the authorization server metadata', async () => {
      const res = await request(ctx.server, '/.well-known/oauth-authorization-server');

      expect(res.status).toBe(200);
      expect(res.body.authorization_endpoint).toMatch(/\/mcp\/oauth\/authorize$/);
      expect(res.body.token_endpoint).toMatch(/\/mcp\/oauth\/token$/);
      expect(res.body.registration_endpoint).toMatch(/\/mcp\/oauth\/register$/);
      expect(res.body.response_types_supported).toEqual(['code']);
      expect(res.body.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
      expect(res.body.code_challenge_methods_supported).toEqual(['S256']);
      expect(res.body.authorization_response_iss_parameter_supported).toBe(true);
    });

    test('unauthenticated /mcp requests point at the resource metadata', async () => {
      const res = await mcpRpc(undefined, 'tools/list');

      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toMatch(
        /^Bearer resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"$/
      );
    });
  });

  describe('authorization endpoint', () => {
    test('rejects an unregistered redirect_uri without redirecting', async () => {
      const { challenge } = makePkcePair();
      const res = await authorize(challenge, { redirect_uri: 'https://evil.example/cb' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_request');
    });

    test('rejects a request without PKCE in place, never redirecting', async () => {
      // Registration is open, so error redirects would make the endpoint an open redirector.
      const res = await authorize('', { code_challenge: undefined });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_request');
      expect(res.headers.get('location')).toBeNull();
    });
  });

  describe('consent', () => {
    test('describes a pending authorization request to the admin', async () => {
      const { challenge } = makePkcePair();
      const ticket = await getTicket(challenge);

      const res = await rq.get('/admin/mcp/oauth/authorization-request', { query: { ticket } });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        client: { name: 'MCP OAuth API test client' },
        redirectUri: REDIRECT_URI,
        redirectHost: '127.0.0.1:33418',
      });
    });

    test('rejects an invalid ticket', async () => {
      const res = await rq.get('/admin/mcp/oauth/authorization-request', {
        query: { ticket: 'garbage' },
      });

      expect(res.status).toBe(400);
    });

    test('requires admin authentication', async () => {
      const { challenge } = makePkcePair();
      const ticket = await getTicket(challenge);

      const res = await request(ctx.server, '/admin/mcp/oauth/consent', {
        method: 'POST',
        body: { ticket, decision: 'approve' },
      });

      expect(res.status).toBe(401);
    });

    test('a denial redirects back with access_denied and no code', async () => {
      const { challenge } = makePkcePair();
      const ticket = await getTicket(challenge);

      const res = await rq.post('/admin/mcp/oauth/consent', {
        body: { ticket, decision: 'deny' },
      });

      expect(res.status).toBe(200);
      const redirectTo = new URL(res.body.data.redirectTo);
      expect(redirectTo.searchParams.get('error')).toBe('access_denied');
      expect(redirectTo.searchParams.get('code')).toBeNull();
    });
  });

  describe('token issuance and MCP access', () => {
    test('the full authorization code + PKCE flow yields a working MCP token', async () => {
      const tokens = await obtainGrant();

      await expect(listTools(tokens.access_token)).resolves.toContain(TEST_TOOL_NAME);
    });

    test('rejects a wrong PKCE verifier', async () => {
      const { challenge } = makePkcePair();
      const { verifier: otherVerifier } = makePkcePair();
      const ticket = await getTicket(challenge);
      const code = await approve(ticket);

      const res = await exchangeCode(code, otherVerifier);

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_grant');
    });

    test('a replayed code is rejected and revokes the tokens it issued', async () => {
      const { verifier, challenge } = makePkcePair();
      const ticket = await getTicket(challenge);
      const code = await approve(ticket);

      const first = await exchangeCode(code, verifier);
      expect(first.status).toBe(200);

      const replay = await exchangeCode(code, verifier);
      expect(replay.status).toBe(400);
      expect(replay.body.error).toBe('invalid_grant');

      const res = await mcpRpc(first.body.access_token, 'tools/list');
      expect(res.status).toBe(401);
    });

    test('refresh rotates the tokens, with a reuse grace window, then reuse revokes the grant', async () => {
      const tokens = await obtainGrant();

      const rotated = await refresh(tokens.refresh_token);
      expect(rotated.status).toBe(200);
      expect(rotated.body.refresh_token).not.toBe(tokens.refresh_token);

      await expect(listTools(rotated.body.access_token)).resolves.toContain(TEST_TOOL_NAME);

      // An immediate reuse (a retry after a lost response) is within the grace window and
      // resolves to the same rotated session instead of killing the grant.
      const graced = await refresh(tokens.refresh_token);
      expect(graced.status).toBe(200);
      await expect(listTools(graced.body.access_token)).resolves.toContain(TEST_TOOL_NAME);

      // Rotate again, then replay the FIRST token: its child has itself been rotated, so
      // the grace no longer applies and the reuse is treated as a leak — the family dies.
      const rotatedTwice = await refresh(graced.body.refresh_token);
      expect(rotatedTwice.status).toBe(200);

      const replay = await refresh(tokens.refresh_token);
      expect(replay.status).toBe(400);
      expect(replay.body.error).toBe('invalid_grant');

      const afterReplay = await refresh(rotatedTwice.body.refresh_token);
      expect(afterReplay.status).toBe(400);

      const res = await mcpRpc(rotatedTwice.body.access_token, 'tools/list');
      expect(res.status).toBe(401);
    });

    test('revocation kills the grant immediately', async () => {
      const tokens = await obtainGrant();

      const res = await request(ctx.server, '/mcp/oauth/revoke', {
        method: 'POST',
        body: { client_id: clientId, token: tokens.refresh_token },
      });
      expect(res.status).toBe(200);

      const mcpRes = await mcpRpc(tokens.access_token, 'tools/list');
      expect(mcpRes.status).toBe(401);
    });

    test('deactivating the admin user cuts MCP access on the next request', async () => {
      const tokens = await obtainGrant();
      await expect(listTools(tokens.access_token)).resolves.toContain(TEST_TOOL_NAME);

      const me = await rq.get('/admin/users/me');
      expect(me.status).toBe(200);
      const userId = me.body.data.id;

      await queryDb(ctx.server, 'admin::user', 'update', {
        where: { id: userId },
        data: { isActive: false },
      });

      try {
        const res = await mcpRpc(tokens.access_token, 'tools/list');
        expect(res.status).toBe(401);
      } finally {
        await queryDb(ctx.server, 'admin::user', 'update', {
          where: { id: userId },
          data: { isActive: true },
        });
      }
    });

    test('admin API tokens keep working on /mcp with OAuth enabled', async () => {
      const tokenRes = await rq.post('/admin/admin-tokens', {
        body: { name: 'mcp-oauth-coexistence-token' },
      });
      expect(tokenRes.status).toBe(201);

      const res = await mcpRpc(tokenRes.body.data.accessKey, 'tools/list');

      expect(res.status).toBe(200);
      expect(parseMcpResponse(res).error).toBeUndefined();
    });
  });
});
