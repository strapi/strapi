import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldDependency,
  scaffoldServerScript,
  seed,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  userLogin,
  type TestApp,
} from '../../../../helpers';
import { asRq, type Rq } from '../../utils/rq';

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

/** The columns of a history version the tests read. */
interface HistoryVersionRow {
  status: string;
  source: string | null;
  authorType: string | null;
  authorModel: string | null;
  authorId: string | null;
}

let ctx: TestApp;
// The gated block checks its feature on this server, started in the next beforeAll
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'cm-history-content-api',
    scaffold(app) {
      scaffoldContentType(app, noteModel);
      // The old test app had the GraphQL plugin
      scaffoldDependency(app, '@strapi/plugin-graphql');
      scaffoldServerScript(app, path.join(__dirname, 'server/history.js'));
    },
  });
});

afterAll(stopAllServers);

describeIfFeature('cms-content-history', getServer, 'History of Content API writes', () => {
  let adminRequest: Rq;
  let tokenRequest: Rq;
  let token: { id: Data.ID; documentId: Data.DocumentID };

  const settleTransactionHooks = () => runInServer(ctx.server, 'history', 'settleTransactionHooks');

  const createToken = async (name: string) => {
    const {
      apiTokens: [{ accessKey, id }],
    } = await seed(ctx.server, { apiTokens: [{ name, type: 'full-access' }] });

    const record = await queryDb<{ id: Data.ID; documentId: Data.DocumentID }>(
      ctx.server,
      'admin::api-token',
      'findOne',
      { where: { id } }
    );

    return { token: record, request: asRq(createClient(ctx.server, { token: accessKey })) };
  };

  const restCreate = (title: string, qs: Record<string, unknown> = {}) =>
    tokenRequest({ method: 'POST', url: '/api/notes', qs, body: { data: { title } } });

  const restUpdate = (documentId: Data.DocumentID, title: string) =>
    tokenRequest({ method: 'PUT', url: `/api/notes/${documentId}`, body: { data: { title } } });

  const graphqlUpdate = (documentId: Data.DocumentID, title: string) =>
    tokenRequest({
      method: 'POST',
      url: '/graphql',
      body: {
        query: `mutation ($documentId: ID!, $data: NoteInput!) {
          updateNote(documentId: $documentId, data: $data) { documentId }
        }`,
        variables: { documentId, data: { title } },
      },
    });

  const findVersions = async () => {
    await settleTransactionHooks();

    return queryDb<HistoryVersionRow[]>(ctx.server, HISTORY_VERSION_UID, 'findMany', {
      where: { contentType: noteUid },
    });
  };

  const findNoteVersions = async (documentId: Data.DocumentID) => {
    await settleTransactionHooks();
    const { body } = await adminRequest({
      method: 'GET',
      url: `/content-manager/history-versions/?contentType=${noteUid}&documentId=${documentId}`,
    });

    return body.data;
  };

  const deleteVersions = async () => {
    await settleTransactionHooks();
    await queryDb(ctx.server, HISTORY_VERSION_UID, 'deleteMany', { where: {} });
  };

  // Through the Users & Permissions settings of the admin
  const allowNoteCreate = async (roleType: 'public' | 'authenticated') => {
    const { body: list } = await adminRequest({ method: 'GET', url: '/users-permissions/roles' });
    const role = list.roles.find(({ type }: { type: string }) => type === roleType);
    const { body } = await adminRequest({
      method: 'GET',
      url: `/users-permissions/roles/${role.id}`,
    });
    const { permissions } = body.role;
    permissions['api::note'] = {
      controllers: { note: { create: { enabled: true, policy: '' } } },
    };
    const res = await adminRequest({
      method: 'PUT',
      url: `/users-permissions/roles/${role.id}`,
      body: { permissions },
    });
    expect(res.statusCode).toBe(200);
  };

  const expectContentApiTokenVersion = (version: HistoryVersionRow) => {
    expect(version).toMatchObject({
      source: 'content-api',
      authorType: 'token',
      authorModel: 'admin::api-token',
      authorId: token.documentId,
    });
  };

  beforeAll(async () => {
    adminRequest = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    ({ token, request: tokenRequest } = await createToken('Mobile app'));
  });

  beforeEach(async () => {
    await deleteVersions();
  });

  test('Records a REST create and update made with an API token', async () => {
    const created = await restCreate('Hello');
    await restUpdate(created.body.data.documentId, 'Hello again');

    const versions = await findVersions();
    expect(versions).toHaveLength(2);
    versions.forEach(expectContentApiTokenVersion);
  });

  test('Records a GraphQL update made with an API token', async () => {
    const created = await restCreate('Hello');
    await deleteVersions();

    await graphqlUpdate(created.body.data.documentId, 'Hello again');

    const versions = await findVersions();
    expect(versions).toHaveLength(1);
    expectContentApiTokenVersion(versions[0]);
  });

  test('Records one published version when a document is created as published', async () => {
    await restCreate('Hello', { status: 'published' });

    const versions = await findVersions();
    expect(versions).toHaveLength(1);
    expect(versions[0].status).toBe('published');
  });

  test('Shows the API token as the author of a write', async () => {
    const created = await restCreate('Hello');

    const versions = await findNoteVersions(created.body.data.documentId);
    expect(versions[0].author).toEqual({
      type: 'token',
      model: 'admin::api-token',
      id: token.documentId,
      name: 'Mobile app',
    });
  });

  test('Shows a deleted token when the API token is deleted', async () => {
    const { token: shortLivedToken, request } = await createToken('Short lived');
    const created = await request({
      method: 'POST',
      url: '/api/notes',
      body: { data: { title: 'Hello' } },
    });

    const revoked = await adminRequest({
      method: 'DELETE',
      url: `/admin/api-tokens/${shortLivedToken.id}`,
    });
    expect(revoked.statusCode).toBe(200);

    const versions = await findNoteVersions(created.body.data.documentId);
    expect(versions[0].author).toEqual({
      type: 'token',
      model: 'admin::api-token',
      id: null,
      name: null,
    });
  });

  test('Records a write with no authentication with no author', async () => {
    await allowNoteCreate('public');

    await asRq(createClient(ctx.server))({
      method: 'POST',
      url: '/api/notes',
      body: { data: { title: 'Hello' } },
    });

    const versions = await findVersions();
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      source: 'content-api',
      authorType: null,
      authorModel: null,
      authorId: null,
    });
  });

  describe('Writes made by an end user', () => {
    let endUser: { id: Data.ID; documentId: Data.DocumentID };
    let userRequest: Rq;

    beforeAll(async () => {
      await allowNoteCreate('authenticated');
      await seed(ctx.server, {
        users: [
          {
            role: 'authenticated',
            username: 'history-end-user',
            email: 'history-end-user@strapi.io',
            password: 'Test1234!',
            confirmed: true,
          },
        ],
      });
      const { jwt, user } = await userLogin(ctx.server, {
        identifier: 'history-end-user@strapi.io',
        password: 'Test1234!',
      });
      endUser = user;
      userRequest = asRq(createClient(ctx.server, { token: jwt }));
    });

    test('Records a write with the end user as its author', async () => {
      const created = await userRequest({
        method: 'POST',
        url: '/api/notes',
        body: { data: { title: 'Hello' } },
      });

      const versions = await findNoteVersions(created.body.data.documentId);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        source: 'content-api',
        author: {
          type: 'person',
          model: 'plugin::users-permissions.user',
          id: endUser.documentId,
          name: 'history-end-user',
        },
      });
    });

    test('Shows a deleted author when the end user is deleted', async () => {
      const created = await userRequest({
        method: 'POST',
        url: '/api/notes',
        body: { data: { title: 'Hello' } },
      });

      await queryDb(ctx.server, 'plugin::users-permissions.user', 'delete', {
        where: { id: endUser.id },
      });

      const versions = await findNoteVersions(created.body.data.documentId);
      expect(versions[0].author).toEqual({
        type: 'person',
        model: 'plugin::users-permissions.user',
        id: null,
        name: null,
      });
    });
  });
});
