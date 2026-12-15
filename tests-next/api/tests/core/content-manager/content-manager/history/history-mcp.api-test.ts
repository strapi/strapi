import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldConfig,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../../helpers';
import { createMcpClient, expectToolOk } from '../../../mcp/utils/mcp-client';
import { asRq } from '../../utils/rq';

const HISTORY_VERSION_UID: UID.ContentType = 'plugin::content-manager.history-version';

const noteUid: UID.ContentType = 'api::note.note';
const noteModel: ContentTypeDefinition = {
  draftAndPublish: true,
  singularName: 'note',
  pluralName: 'notes',
  displayName: 'Note',
  kind: 'collectionType',
  attributes: {
    title: {
      type: 'string',
    },
  },
};

const CM_ACTIONS = {
  read: 'plugin::content-manager.explorer.read',
  create: 'plugin::content-manager.explorer.create',
  update: 'plugin::content-manager.explorer.update',
  publish: 'plugin::content-manager.explorer.publish',
} as const;

/** The columns of a history version the tests read. */
interface HistoryVersionRow {
  source: string | null;
  status: string;
  authorType: string | null;
  authorModel: string | null;
  authorId: string | null;
}

const tokenOwner = {
  email: 'history-mcp-owner@test.com',
  firstname: 'History',
  lastname: 'Owner',
  password: 'Password123',
};

let ctx: TestApp;
// The gated block checks its feature on this server, started in the next beforeAll
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'cm-history-mcp',
    scaffold(app) {
      scaffoldContentType(app, noteModel);
      scaffoldConfig(app, 'features', { future: { adminTokens: true } });
      scaffoldConfig(app, 'server', { mcp: { enabled: true } });
      scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
      scaffoldServerScript(app, path.join(__dirname, 'server/history.js'));
    },
    seed: { adminUsers: [SUPER_ADMIN, { ...tokenOwner, roles: ['strapi-super-admin'] }] },
  });
});

afterAll(stopAllServers);

describeIfFeature('cms-content-history', getServer, 'History of MCP writes', () => {
  let mcp: ReturnType<typeof createMcpClient>;
  let accessKey: string;
  let tokenOwnerDocumentId: Data.DocumentID;

  const permission = (action: string, properties = {}) => ({
    action,
    subject: noteUid,
    conditions: [],
    properties,
  });

  const settleTransactionHooks = () => runInServer(ctx.server, 'history', 'settleTransactionHooks');

  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await mcp.callTool(accessKey, name, args);

    expectToolOk(response);

    return response;
  };

  const createNote = async (title: string) => {
    const response = await callTool('create_note', { data: { title } });
    const data = response.result?.structuredContent?.data as { documentId: Data.DocumentID };

    return data.documentId;
  };

  const findVersions = async () => {
    await settleTransactionHooks();

    return queryDb<HistoryVersionRow[]>(ctx.server, HISTORY_VERSION_UID, 'findMany', {
      where: { contentType: noteUid },
    });
  };

  const deleteVersions = async () => {
    await settleTransactionHooks();
    await queryDb(ctx.server, HISTORY_VERSION_UID, 'deleteMany', { where: {} });
  };

  const expectMcpVersion = (version: HistoryVersionRow, status: string) => {
    expect(version).toMatchObject({
      source: 'mcp',
      status,
      authorType: 'person',
      authorModel: 'admin::user',
      authorId: tokenOwnerDocumentId,
    });
  };

  beforeAll(async () => {
    const rq = asRq(await createAdminClient(ctx.server, tokenOwner));
    const { body: me } = await rq({ url: '/admin/users/me', method: 'GET' });
    tokenOwnerDocumentId = me.data.documentId;

    const { statusCode, body } = await rq({
      url: '/admin/admin-tokens',
      method: 'POST',
      body: {
        name: 'history-mcp-token',
        adminPermissions: [
          permission(CM_ACTIONS.read, { fields: ['title'] }),
          permission(CM_ACTIONS.create, { fields: ['title'] }),
          permission(CM_ACTIONS.update, { fields: ['title'] }),
          permission(CM_ACTIONS.publish),
        ],
      },
    });
    expect(statusCode).toBe(201);
    accessKey = body.data.accessKey;

    mcp = createMcpClient(ctx.server, 'strapi-mcp-history-test');
    await mcp.initializeSession(accessKey);
  });

  beforeEach(async () => {
    await deleteVersions();
  });

  test('Records a draft version for a create', async () => {
    await createNote('Hello');

    const versions = await findVersions();
    expect(versions).toHaveLength(1);
    expectMcpVersion(versions[0], 'draft');
  });

  test('Records a version for an update', async () => {
    const documentId = await createNote('Hello');
    await deleteVersions();

    await callTool('update_note', { documentId, data: { title: 'Hello again' } });

    const versions = await findVersions();
    expect(versions).toHaveLength(1);
    expectMcpVersion(versions[0], 'draft');
  });

  test('Records one published version for a publish, and no draft version', async () => {
    const documentId = await createNote('Hello');
    await deleteVersions();

    await callTool('publish_note', { documentId });

    const versions = await findVersions();
    expect(versions).toHaveLength(1);
    expectMcpVersion(versions[0], 'published');
  });

  test('Records one version for an unpublish', async () => {
    const documentId = await createNote('Hello');
    await callTool('publish_note', { documentId });
    await deleteVersions();

    await callTool('unpublish_note', { documentId });

    const versions = await findVersions();
    expect(versions).toHaveLength(1);
    expectMcpVersion(versions[0], 'draft');
  });

  test('Shows the token owner as the author in the versions list', async () => {
    const documentId = await createNote('Hello');
    await settleTransactionHooks();

    const adminRequest = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    const { body } = await adminRequest({
      method: 'GET',
      url: `/content-manager/history-versions/?contentType=${noteUid}&documentId=${documentId}`,
    });

    expect(body.data[0].author).toEqual({
      type: 'person',
      model: 'admin::user',
      id: tokenOwnerDocumentId,
      name: 'History Owner',
    });
  });
});
