import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldConfig,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  request,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type Method,
  type TestApp,
} from '../../helpers';
import {
  createMcpClient,
  MCP_PROTOCOL_VERSION,
  parseMcpResponse,
  type AdminPermission,
  type AdminToken,
} from './utils/mcp-client';

const TEST_TOOL_NAME = 'mcp-refresh-test-tool';
const AUTHORIZED_ACTION = 'admin::webhooks.read';

/** The JSON-RPC errors of the MCP endpoint (`services/mcp/utils/jsonRpcErrors.ts` in core). */
const JSON_RPC_ERRORS = {
  AUTHENTICATION_REQUIRED: { code: -32000, message: 'Authentication required', httpStatus: 401 },
  METHOD_NOT_ALLOWED: { code: -32601, message: 'Method not allowed', httpStatus: 405 },
} as const;

describe('MCP admin token authentication (api)', () => {
  let ctx: TestApp;
  let rq: Client;
  let mcp: ReturnType<typeof createMcpClient>;
  let tokenCount = 0;

  const deleteAllAdminTokens = async () => {
    await queryDb(ctx.server, 'admin::api-token', 'deleteMany', { where: { kind: 'admin' } });
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'mcp-auth',
      scaffold(app) {
        scaffoldConfig(app, 'features', { future: { adminTokens: true } });
        scaffoldConfig(app, 'server', { mcp: { enabled: true } });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
        scaffoldServerScript(app, path.join(__dirname, 'server/mcp-test-tool.js'));
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    mcp = createMcpClient(ctx.server, 'strapi-mcp-api-test');
  });

  afterAll(stopAllServers);

  afterEach(async () => {
    await deleteAllAdminTokens();
  });

  const createAdminToken = async (
    overrides: Partial<{
      name: string;
      lifespan: number | null;
      adminPermissions: AdminPermission[];
    }> = {}
  ): Promise<AdminToken> => {
    tokenCount += 1;

    const res = await rq.post('/admin/admin-tokens', {
      body: {
        name: `mcp-auth-token-${tokenCount}`,
        ...overrides,
      },
    });

    expect(res.status).toBe(201);
    return res.body.data;
  };

  const mcpRequest = (
    method: Extract<Method, 'GET' | 'POST' | 'DELETE'>,
    accessKey?: string,
    sessionId?: string | string[],
    body?: Record<string, unknown>
  ) => {
    const headers: Record<string, string> = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    };

    if (sessionId !== undefined) {
      // Repeated header lines reach the server joined with a comma, as sent here.
      headers['mcp-session-id'] = Array.isArray(sessionId) ? sessionId.join(', ') : sessionId;
      headers['Mcp-Protocol-Version'] = MCP_PROTOCOL_VERSION;
    }

    // fetch refuses a body on GET; the GET and DELETE handlers answer without reading it.
    return request(ctx.server, '/mcp', {
      method,
      token: accessKey,
      headers,
      body: method === 'GET' ? undefined : body,
    });
  };

  const expectJsonRpcError = (
    res: Awaited<ReturnType<typeof mcpRequest>>,
    errorKey: keyof typeof JSON_RPC_ERRORS
  ) => {
    const expectedError = JSON_RPC_ERRORS[errorKey];
    expect(res.status).toBe(expectedError.httpStatus);

    expect(parseMcpResponse(res)).toMatchObject({
      jsonrpc: '2.0',
      error: {
        code: expectedError.code,
        message: expectedError.message,
      },
      id: null,
    });
  };

  const setAdminTokenPermissions = async (
    token: AdminToken,
    adminPermissions: AdminPermission[]
  ) => {
    const res = await rq.put(`/admin/admin-tokens/${token.id}`, {
      body: {
        name: token.name,
        adminPermissions,
      },
    });

    expect(res.status).toBe(200);
  };

  describe('unauthorized requests', () => {
    test('POST /mcp returns JSON-RPC authentication error without a bearer token', async () => {
      const res = await mcpRequest('POST', undefined, undefined, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      });

      expectJsonRpcError(res, 'AUTHENTICATION_REQUIRED');
      // OAuth is disabled here, so no resource metadata is advertised.
      expect(res.headers.get('www-authenticate')).toBeNull();
    });

    test.each(['GET', 'DELETE'] as const)(
      '%s /mcp is not supported (stateless MCP is POST-only)',
      async (method) => {
        const res = await mcpRequest(method, undefined, undefined, {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
        });

        expectJsonRpcError(res, 'METHOD_NOT_ALLOWED');
      }
    );
  });

  test('revoked token is rejected after MCP handshake', async () => {
    const token = await createAdminToken();
    await mcp.initializeSession(token.accessKey);

    const revokeRes = await rq.delete(`/admin/admin-tokens/${token.id}`);
    expect(revokeRes.status).toBe(200);

    const res = await mcp.rpc(token.accessKey, 'tools/list');

    expectJsonRpcError(res, 'AUTHENTICATION_REQUIRED');
  });

  test('expired token is rejected after MCP handshake', async () => {
    const token = await createAdminToken();
    await mcp.initializeSession(token.accessKey);

    await queryDb(ctx.server, 'admin::api-token', 'update', {
      where: { id: token.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await mcp.rpc(token.accessKey, 'tools/list');

    expectJsonRpcError(res, 'AUTHENTICATION_REQUIRED');
  });

  test('sequential tools/list calls reflect admin token permission changes (stateless)', async () => {
    const token = await createAdminToken({
      adminPermissions: [
        { action: AUTHORIZED_ACTION, subject: null, conditions: [], properties: {} },
      ],
    });
    await mcp.initializeSession(token.accessKey);

    await expect(mcp.listToolNames(token.accessKey)).resolves.toContain(TEST_TOOL_NAME);

    await setAdminTokenPermissions(token, []);

    await expect(mcp.listToolNames(token.accessKey)).resolves.not.toContain(TEST_TOOL_NAME);
  });

  test('authenticated GET and DELETE return method-not-allowed (MCP is POST-only)', async () => {
    const token = await createAdminToken();

    const getRes = await mcpRequest('GET', token.accessKey, 'not-a-uuid');
    expectJsonRpcError(getRes, 'METHOD_NOT_ALLOWED');

    const deleteRes = await mcpRequest('DELETE', token.accessKey, 'not-a-uuid');
    expectJsonRpcError(deleteRes, 'METHOD_NOT_ALLOWED');
  });

  test('authenticated GET and DELETE return method-not-allowed even with multiple session headers', async () => {
    const token = await createAdminToken();
    const sessionIds = [
      '12345678-1234-1234-1234-123456789abc',
      '12345678-1234-1234-1234-123456789abd',
    ];

    const getRes = await mcpRequest('GET', token.accessKey, sessionIds);
    expectJsonRpcError(getRes, 'METHOD_NOT_ALLOWED');

    const deleteRes = await mcpRequest('DELETE', token.accessKey, sessionIds);
    expectJsonRpcError(deleteRes, 'METHOD_NOT_ALLOWED');
  });
});
