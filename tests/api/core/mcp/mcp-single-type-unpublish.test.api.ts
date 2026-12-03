import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import type { Core, UID } from '@strapi/types';
import { createMcpClient, expectExecutionError } from './utils/mcp-client';

const MODEL_UID: UID.SingleType = 'api::mcp-unpublish-single.mcp-unpublish-single';
const TOOL = 'unpublish_mcp-unpublish-single';

const ct = {
  kind: 'singleType',
  displayName: 'mcp-unpublish-single',
  singularName: 'mcp-unpublish-single',
  pluralName: 'mcp-unpublish-singles',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
  },
};

describe('MCP unpublish of a single type (api)', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let rq: Awaited<ReturnType<typeof createAuthRequest>>;
  let mcp: ReturnType<typeof createMcpClient>;
  let accessKey: string;

  const deleteAllAdminTokens = async () => {
    await strapi.db.query('admin::api-token').deleteMany({ where: { kind: 'admin' } });
  };

  beforeAll(async () => {
    await builder.addContentType(ct).build();

    strapi = await createStrapiInstance({
      register({ strapi: instance }) {
        instance.config.set('features.future.adminTokens', true);
        instance.config.set('server.mcp.enabled', true);
      },
      bootstrap() {},
    });
    strapi.config.set('admin.secrets.encryptionKey', 'test-encryption-key');

    rq = await createAuthRequest({ strapi });
    mcp = createMcpClient(strapi, 'strapi-mcp-single-type-unpublish-test');
    await deleteAllAdminTokens();

    // read, publish (also unpublish) and update (also discard)
    const adminPermissions = ['read', 'publish', 'update'].map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: MODEL_UID,
      conditions: [],
      properties: action === 'publish' ? {} : { fields: ['title'] },
    }));
    const res = await rq({
      url: '/admin/admin-tokens',
      method: 'POST',
      body: { name: 'mcp-single-type-unpublish-token', adminPermissions },
    });
    expect(res.statusCode).toBe(201);
    accessKey = res.body.data.accessKey;
    await mcp.initializeSession(accessKey);
  });

  beforeEach(async () => {
    await strapi.db.query(MODEL_UID).deleteMany({});
  });

  afterAll(async () => {
    await strapi.db.query(MODEL_UID).deleteMany({});
    await deleteAllAdminTokens();
    await strapi.destroy();
    await builder.cleanup();
  });

  test.each([
    ['unpublish', {}],
    ['unpublish and discard the draft', { discardDraft: true }],
  ])('%s reports not found when the single type was never published', async (_label, args) => {
    await strapi.documents(MODEL_UID).create({ data: { title: 'Draft only' } as never });

    expectExecutionError(await mcp.callTool(accessKey, TOOL, args), TOOL, 'Document not found');

    // The draft is left as it was
    const rows = await strapi.db.query(MODEL_UID).findMany({});

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'Draft only', publishedAt: null });
  });
});
