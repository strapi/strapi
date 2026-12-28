import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldConfig,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';
import { createMcpClient, expectToolError, expectToolOk } from './utils/mcp-client';

const MODEL_UID: UID.ContentType = 'api::mcp-limit-doc.mcp-limit-doc';
const SLUG = 'mcp-limit-doc';
const LIMIT = 10;

describe('MCP tool input element limit (api)', () => {
  let ctx: TestApp;
  let rq: Client;
  let mcp: ReturnType<typeof createMcpClient>;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'mcp-input-limit',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'mcp-limit-doc',
          pluralName: 'mcp-limit-docs',
          displayName: 'mcp-limit-doc',
          attributes: {
            title: { type: 'string' },
            tags: { type: 'json' },
          },
        });
        scaffoldConfig(app, 'features', { future: { adminTokens: true } });
        scaffoldConfig(app, 'server', { mcp: { enabled: true, maxToolInputElements: LIMIT } });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    mcp = createMcpClient(ctx.server, 'strapi-mcp-limit-test');
  });

  afterAll(stopAllServers);

  const countDocuments = async () =>
    (await documents<unknown[]>(ctx.server, MODEL_UID, 'findMany', {})).length;

  test('rejects a tool call above the configured limit without creating an entry', async () => {
    const adminPermissions = ['create', 'read'].map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: MODEL_UID,
      conditions: [],
      properties: { fields: ['title', 'tags'] },
    }));
    const res = await rq.post('/admin/admin-tokens', {
      body: { name: 'mcp-limit-token', adminPermissions },
    });
    expect(res.status).toBe(201);
    const token = res.body.data;
    await mcp.initializeSession(token.accessKey);

    // `data`, `title` and `tags` count toward the limit, plus one per array element.
    const createWithTags = (count: number) =>
      mcp.callTool(token.accessKey, `create_${SLUG}`, {
        data: { title: `${count} tags`, tags: Array.from({ length: count }, () => 'tag') },
      });

    expectToolError(await createWithTags(LIMIT - 2), `maximum of ${LIMIT} elements`);
    expect(await countDocuments()).toBe(0);

    expectToolOk(await createWithTags(LIMIT - 3));
    expect(await countDocuments()).toBe(1);
  });
});
