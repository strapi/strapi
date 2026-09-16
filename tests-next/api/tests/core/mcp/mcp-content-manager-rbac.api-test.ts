import type { UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldConfig,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';
import { createMcpClient, type AdminPermission, type AdminToken } from './utils/mcp-client';
import { getStrictClientUsableTools, JSON_SCHEMA_2020_12 } from './utils/strict-tool-client';

const MODEL_UID: UID.ContentType = 'api::mcp-rbac-doc.mcp-rbac-doc';
const SLUG = 'mcp-rbac-doc';

const CM_ACTIONS = {
  read: 'plugin::content-manager.explorer.read',
  create: 'plugin::content-manager.explorer.create',
  update: 'plugin::content-manager.explorer.update',
  delete: 'plugin::content-manager.explorer.delete',
} as const;

describe('MCP content-manager CRUD RBAC (api)', () => {
  let ctx: TestApp;
  let rq: Client;
  let mcp: ReturnType<typeof createMcpClient>;
  let tokenCount = 0;

  const deleteAllAdminTokens = async () => {
    await queryDb(ctx.server, 'admin::api-token', 'deleteMany', { where: { kind: 'admin' } });
  };

  const deleteAllDocuments = async () => {
    await queryDb(ctx.server, MODEL_UID, 'deleteMany', {});
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'mcp-cm-rbac',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'mcp-rbac-doc',
          pluralName: 'mcp-rbac-docs',
          displayName: 'mcp-rbac-doc',
          attributes: {
            title: { type: 'string' },
            secret: { type: 'string' },
            publishedOn: { type: 'date' },
          },
        });
        scaffoldConfig(app, 'features', { future: { adminTokens: true } });
        scaffoldConfig(app, 'server', { mcp: { enabled: true } });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    mcp = createMcpClient(ctx.server, 'strapi-mcp-rbac-test');
  });

  afterAll(stopAllServers);

  afterEach(async () => {
    await deleteAllDocuments();
    await deleteAllAdminTokens();
  });

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  const createAdminToken = async (adminPermissions: AdminPermission[]): Promise<AdminToken> => {
    tokenCount += 1;
    const res = await rq.post('/admin/admin-tokens', {
      body: { name: `mcp-rbac-token-${tokenCount}`, adminPermissions },
    });
    expect(res.status).toBe(201);
    return res.body.data;
  };

  const fieldPermission = (action: string, fields: string[]): AdminPermission => ({
    action,
    subject: MODEL_UID,
    conditions: [],
    properties: { fields },
  });

  const actionPermission = (action: string): AdminPermission => ({
    action,
    subject: MODEL_UID,
    conditions: [],
    properties: {},
  });

  const findAllDocuments = () =>
    documents<Array<Record<string, unknown>>>(ctx.server, MODEL_UID, 'findMany', {});

  // ---------------------------------------------------------------------------
  // Tests
  // ---------------------------------------------------------------------------

  test('strict clients retain every advertised content-manager tool', async () => {
    const fields = ['title', 'secret', 'publishedOn'];
    const token = await createAdminToken([
      fieldPermission(CM_ACTIONS.read, fields),
      fieldPermission(CM_ACTIONS.create, fields),
      fieldPermission(CM_ACTIONS.update, fields),
      actionPermission(CM_ACTIONS.delete),
    ]);
    await mcp.initializeSession(token.accessKey);

    const advertisedTools = await mcp.listTools(token.accessKey);
    expect(advertisedTools.length).toBeGreaterThan(0);
    expect(getStrictClientUsableTools(advertisedTools)).toHaveLength(advertisedTools.length);

    for (const tool of advertisedTools) {
      expect([undefined, JSON_SCHEMA_2020_12]).toContain(tool.inputSchema.$schema);
      if (tool.outputSchema !== undefined) {
        expect([undefined, JSON_SCHEMA_2020_12]).toContain(tool.outputSchema.$schema);
      }
    }

    const listTool = advertisedTools.find((tool) => tool.name === `list_${SLUG}`);
    expect(listTool).toBeDefined();
    expect(listTool?.inputSchema).toHaveProperty('$defs');
    expect(JSON.stringify(listTool?.inputSchema)).toContain('"$ref":"#/$defs/');
    expect(JSON.stringify(listTool?.inputSchema)).not.toContain('"definitions"');

    const createTool = advertisedTools.find((tool) => tool.name === `create_${SLUG}`);
    expect(createTool).toBeDefined();
    expect(createTool?.inputSchema).toMatchObject({
      properties: {
        data: {
          additionalProperties: false,
          properties: {
            // Advertised shape only: this suite matches the JSON Schema from `tools/list` and
            // does not exercise server validation. Non-required attributes are optional and
            // nullable in every mode, and `.nullable()` emits `anyOf: [<inner>, { type: 'null' }]`.
            // The server-side counterpart (`addRequiredValidation`'s `.nullable()` else-branch)
            // is pinned in the entity-validator suite.
            publishedOn: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          },
        },
      },
    });
    expect(createTool?.outputSchema).toHaveProperty('additionalProperties', {});
    expect(JSON.stringify(advertisedTools.map((tool) => tool.outputSchema))).not.toContain(
      '"default":'
    );
  });

  test('get tool output omits fields the token cannot read', async () => {
    const seeded = await documents<{ documentId: string }>(ctx.server, MODEL_UID, 'create', {
      data: { title: 'visible', secret: 'hidden' },
    });

    const token = await createAdminToken([fieldPermission(CM_ACTIONS.read, ['title'])]);
    await mcp.initializeSession(token.accessKey);

    const response = await mcp.callTool(token.accessKey, `get_${SLUG}`, {
      documentId: seeded.documentId,
    });

    expect(response.error).toBeUndefined();
    expect(response.result?.isError).not.toBe(true);

    const data = response.result?.structuredContent?.data as Record<string, unknown> | undefined;
    expect(data).toBeDefined();
    expect(data?.title).toBe('visible');
    expect(data).not.toHaveProperty('secret');
  });

  test('create tool rejects input fields the token is not permitted to write', async () => {
    const token = await createAdminToken([fieldPermission(CM_ACTIONS.create, ['title'])]);
    await mcp.initializeSession(token.accessKey);

    const response = await mcp.callTool(token.accessKey, `create_${SLUG}`, {
      data: { title: 'ok', secret: 'should be rejected by strict schema' },
    });

    expect(response.result?.isError).toBe(true);
    const errorText = response.result?.content?.[0]?.text ?? '';
    expect(errorText).toMatch(/secret/);

    expect(await findAllDocuments()).toHaveLength(0);
  });

  test('create tool persists only the fields the token is permitted to write', async () => {
    const token = await createAdminToken([
      fieldPermission(CM_ACTIONS.create, ['title']),
      fieldPermission(CM_ACTIONS.read, ['title']),
    ]);
    await mcp.initializeSession(token.accessKey);

    const response = await mcp.callTool(token.accessKey, `create_${SLUG}`, {
      data: { title: 'created via mcp' },
    });

    expect(response.error).toBeUndefined();
    expect(response.result?.isError).not.toBe(true);

    const stored = await findAllDocuments();
    expect(stored).toHaveLength(1);
    expect(stored[0].title).toBe('created via mcp');
  });

  test('read-only token cannot see write tools and cannot invoke them', async () => {
    const seeded = await documents<{ documentId: string }>(ctx.server, MODEL_UID, 'create', {
      data: { title: 'seed', secret: 'data' },
    });

    const token = await createAdminToken([fieldPermission(CM_ACTIONS.read, ['title', 'secret'])]);
    await mcp.initializeSession(token.accessKey);

    const advertisedTools = await mcp.listTools(token.accessKey);
    const toolNames = advertisedTools.map((tool) => tool.name);
    expect(toolNames).toContain(`list_${SLUG}`);
    expect(toolNames).toContain(`get_${SLUG}`);
    expect(toolNames).not.toContain(`create_${SLUG}`);
    expect(toolNames).not.toContain(`update_${SLUG}`);
    expect(toolNames).not.toContain(`delete_${SLUG}`);
    expect(getStrictClientUsableTools(advertisedTools)).toHaveLength(advertisedTools.length);

    const response = await mcp.callTool(token.accessKey, `delete_${SLUG}`, {
      documentId: seeded.documentId,
    });
    expect(response.error).toMatchObject({ code: -32602 });
    expect(response.error?.message).toMatch(/disabled/i);

    expect(await findAllDocuments()).toHaveLength(1);
  });
});
