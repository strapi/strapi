import type { UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldConfig,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { createMcpClient, expectExecutionError, type AdminPermission } from './utils/mcp-client';

const MODEL_UID: UID.SingleType = 'api::mcp-unpublish-single.mcp-unpublish-single';
const TOOL = 'unpublish_mcp-unpublish-single';

type Row = { title: string; publishedAt: string | null };

describe('MCP unpublish of a single type (api)', () => {
  let ctx: TestApp;
  let mcp: ReturnType<typeof createMcpClient>;
  let accessKey: string;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'mcp-single-type-unpublish',
      scaffold(app) {
        scaffoldContentType(app, {
          kind: 'singleType',
          displayName: 'mcp-unpublish-single',
          singularName: 'mcp-unpublish-single',
          pluralName: 'mcp-unpublish-singles',
          draftAndPublish: true,
          attributes: {
            title: { type: 'string' },
          },
        });
        scaffoldConfig(app, 'features', { future: { adminTokens: true } });
        scaffoldConfig(app, 'server', { mcp: { enabled: true } });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
      },
    });

    const rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    mcp = createMcpClient(ctx.server, 'strapi-mcp-single-type-unpublish-test');

    // read, publish (also unpublish) and update (also discard)
    const adminPermissions: AdminPermission[] = ['read', 'publish', 'update'].map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: MODEL_UID,
      conditions: [],
      properties: action === 'publish' ? {} : { fields: ['title'] },
    }));
    const res = await rq.post('/admin/admin-tokens', {
      body: { name: 'mcp-single-type-unpublish-token', adminPermissions },
    });
    expect(res.status).toBe(201);
    accessKey = res.body.data.accessKey;
    await mcp.initializeSession(accessKey);
  });

  afterAll(stopAllServers);

  beforeEach(async () => {
    await queryDb(ctx.server, MODEL_UID, 'deleteMany', {});
  });

  test.each([
    ['unpublish', {}],
    ['unpublish and discard the draft', { discardDraft: true }],
  ])('%s reports not found when the single type was never published', async (_label, args) => {
    await documents(ctx.server, MODEL_UID, 'create', { data: { title: 'Draft only' } });

    expectExecutionError(await mcp.callTool(accessKey, TOOL, args), TOOL, 'Document not found');

    // The draft is left as it was
    const rows = await queryDb<Row[]>(ctx.server, MODEL_UID, 'findMany', {});

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'Draft only', publishedAt: null });
  });
});
