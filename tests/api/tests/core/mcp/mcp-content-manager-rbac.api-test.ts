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
const SINGLE_MODEL_UID: UID.ContentType = 'api::mcp-rbac-single.mcp-rbac-single';
const SINGLE_SLUG = 'mcp-rbac-single';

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
    await queryDb(ctx.server, SINGLE_MODEL_UID, 'deleteMany', {});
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
            // json/blocks are valid `fields` projections but excluded from sort/filter
            // eligibility — see the buildFieldsSchema regression test below.
            payload: { type: 'json' },
            body: { type: 'blocks' },
            publishedOn: { type: 'date' },
          },
        });
        // Single-type coverage — the single-type get/write handlers share the same RBAC
        // sanitization path as the collection-type handlers.
        scaffoldContentType(app, {
          kind: 'singleType',
          singularName: 'mcp-rbac-single',
          pluralName: 'mcp-rbac-singles',
          displayName: 'mcp-rbac-single',
          attributes: {
            title: { type: 'string' },
            secret: { type: 'string' },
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

  const fieldPermission = (
    action: string,
    fields: string[],
    subject: UID.ContentType = MODEL_UID
  ): AdminPermission => ({
    action,
    subject,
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

  const findSingleDocument = () =>
    documents<Record<string, unknown> | null>(ctx.server, SINGLE_MODEL_UID, 'findFirst', {});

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
            // nullable in every mode; on a scalar `.nullable()` emits `type: [<type>, 'null']`.
            // The server-side counterpart (`addRequiredValidation`'s `.nullable()` else-branch)
            // is pinned in the entity-validator suite.
            publishedOn: { type: ['string', 'null'] },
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

  // Regression: `fields` was sanitized through permissionChecker.sanitizedQuery.read but
  // never forwarded into the documentManager.findOne options, so the get tool always
  // returned every readable scalar field regardless of the requested projection.
  test('get tool applies the requested "fields" projection instead of returning every readable field', async () => {
    const seeded = await documents<{ documentId: string }>(ctx.server, MODEL_UID, 'create', {
      data: { title: 'visible', secret: 'hidden' },
    });

    // Read is permitted on BOTH fields — this isolates the projection bug from RBAC.
    const token = await createAdminToken([fieldPermission(CM_ACTIONS.read, ['title', 'secret'])]);
    await mcp.initializeSession(token.accessKey);

    const response = await mcp.callTool(token.accessKey, `get_${SLUG}`, {
      documentId: seeded.documentId,
      fields: ['title'],
    });

    expect(response.error).toBeUndefined();
    expect(response.result?.isError).not.toBe(true);

    const data = response.result?.structuredContent?.data as Record<string, unknown> | undefined;
    expect(data).toBeDefined();
    expect(data?.title).toBe('visible');
    // secret is readable (permission-wise) but was not requested — must not appear.
    expect(data).not.toHaveProperty('secret');
  });

  // Regression: buildFieldsSchema reused the sort/filter scalar allowlist, which excludes
  // json/blocks, so `fields: ['payload']`/`fields: ['body']` failed MCP input validation
  // before ever reaching the handler.
  test('get tool accepts json and blocks fields as valid read projections', async () => {
    const seeded = await documents<{ documentId: string }>(ctx.server, MODEL_UID, 'create', {
      data: {
        title: 'visible',
        payload: { role: 'admin', flags: ['a', 'b'] },
        body: [{ type: 'paragraph', children: [{ type: 'text', text: 'Hello' }] }],
      },
    });

    const token = await createAdminToken([
      fieldPermission(CM_ACTIONS.read, ['title', 'payload', 'body']),
    ]);
    await mcp.initializeSession(token.accessKey);

    const payloadResponse = await mcp.callTool(token.accessKey, `get_${SLUG}`, {
      documentId: seeded.documentId,
      fields: ['payload'],
    });
    expect(payloadResponse.result?.isError).not.toBe(true);
    const payloadData = payloadResponse.result?.structuredContent?.data as
      Record<string, unknown> | undefined;
    expect(payloadData?.payload).toEqual({ role: 'admin', flags: ['a', 'b'] });

    const bodyResponse = await mcp.callTool(token.accessKey, `get_${SLUG}`, {
      documentId: seeded.documentId,
      fields: ['body'],
    });
    expect(bodyResponse.result?.isError).not.toBe(true);
    const bodyData = bodyResponse.result?.structuredContent?.data as
      Record<string, unknown> | undefined;
    expect(bodyData?.body).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: 'Hello' }] },
    ]);
  });

  // ---------------------------------------------------------------------------
  // Single-type coverage — the get_/write_ single-type handlers share the same
  // sanitizedQuery.read/sanitizeCreateInput RBAC path exercised above for collection
  // types, but had no dedicated fixture/test in this suite.
  // ---------------------------------------------------------------------------

  describe('single-type RBAC', () => {
    const seedSingle = () =>
      documents(ctx.server, SINGLE_MODEL_UID, 'create', {
        data: { title: 'visible', secret: 'hidden' },
      });

    test('get tool output omits fields the token cannot read', async () => {
      await seedSingle();

      const token = await createAdminToken([
        fieldPermission(CM_ACTIONS.read, ['title'], SINGLE_MODEL_UID),
      ]);
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, `get_${SINGLE_SLUG}`, {});

      expect(response.error).toBeUndefined();
      expect(response.result?.isError).not.toBe(true);

      const data = response.result?.structuredContent?.data as Record<string, unknown> | undefined;
      expect(data).toBeDefined();
      expect(data?.title).toBe('visible');
      expect(data).not.toHaveProperty('secret');
    });

    test('get tool applies the requested "fields" projection', async () => {
      await seedSingle();

      // Read is permitted on BOTH fields — isolates the projection from RBAC.
      const token = await createAdminToken([
        fieldPermission(CM_ACTIONS.read, ['title', 'secret'], SINGLE_MODEL_UID),
      ]);
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, `get_${SINGLE_SLUG}`, {
        fields: ['title'],
      });

      expect(response.result?.isError).not.toBe(true);
      const data = response.result?.structuredContent?.data as Record<string, unknown> | undefined;
      expect(data?.title).toBe('visible');
      expect(data).not.toHaveProperty('secret');
    });

    test('write tool rejects input fields the token is not permitted to write', async () => {
      const token = await createAdminToken([
        fieldPermission(CM_ACTIONS.create, ['title'], SINGLE_MODEL_UID),
        fieldPermission(CM_ACTIONS.update, ['title'], SINGLE_MODEL_UID),
      ]);
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, `write_${SINGLE_SLUG}`, {
        data: { title: 'ok', secret: 'should be rejected by strict schema' },
      });

      expect(response.result?.isError).toBe(true);
      const errorText = response.result?.content?.[0]?.text ?? '';
      expect(errorText).toMatch(/secret/);

      expect(await findSingleDocument()).toBeNull();
    });

    test('write tool persists only the fields the token is permitted to write', async () => {
      const token = await createAdminToken([
        fieldPermission(CM_ACTIONS.create, ['title'], SINGLE_MODEL_UID),
        fieldPermission(CM_ACTIONS.update, ['title'], SINGLE_MODEL_UID),
        fieldPermission(CM_ACTIONS.read, ['title'], SINGLE_MODEL_UID),
      ]);
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, `write_${SINGLE_SLUG}`, {
        data: { title: 'created via mcp' },
      });

      expect(response.error).toBeUndefined();
      expect(response.result?.isError).not.toBe(true);

      const stored = await findSingleDocument();
      expect(stored?.title).toBe('created via mcp');
    });
  });
});
