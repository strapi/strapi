import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * The content manager checks that a document exists before it writes it, but the write is a
 * separate step. When the document is deleted between the check and the write (for example by a
 * concurrent request), the write matches no document. The response must then be a 404, not a
 * 200 with an empty `data`.
 *
 * A document service middleware deletes the document right before the write, to simulate the
 * concurrent delete in a deterministic way. It runs in the server
 * (server/missing-document-response.js).
 */
const COLLECTION_UID: UID.ContentType = 'api::missing-doc-article.missing-doc-article';
const SINGLE_UID: UID.ContentType = 'api::missing-doc-homepage.missing-doc-homepage';

const collectionModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Missing doc article',
  singularName: 'missing-doc-article',
  pluralName: 'missing-doc-articles',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
  },
};

const singleModel: ContentTypeDefinition = {
  kind: 'singleType',
  displayName: 'Missing doc homepage',
  singularName: 'missing-doc-homepage',
  pluralName: 'missing-doc-homepages',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
  },
};

describe('CM API - write on a document deleted after the existence check', () => {
  let ctx: TestApp;
  let rq: Rq;

  const deleteDocumentBefore = (uid: UID.ContentType, action: string) =>
    runInServer(ctx.server, 'missing-document-response', 'deleteDocumentBefore', { uid, action });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-missing-document-response',
      scaffold(app) {
        scaffoldContentType(app, collectionModel);
        scaffoldContentType(app, singleModel);
        scaffoldServerScript(app, path.join(__dirname, 'server/missing-document-response.js'));
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    await runInServer(ctx.server, 'missing-document-response', 'setup');
  });

  afterEach(async () => {
    await runInServer(ctx.server, 'missing-document-response', 'clearTrap');
    await queryDb(ctx.server, COLLECTION_UID, 'deleteMany', {});
    await queryDb(ctx.server, SINGLE_UID, 'deleteMany', {});
  });

  afterAll(stopAllServers);

  describe('Collection types', () => {
    test('update returns 404', async () => {
      const article = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        COLLECTION_UID,
        'create',
        { data: { title: 'Draft' } }
      );
      await deleteDocumentBefore(COLLECTION_UID, 'update');

      const res = await rq({
        method: 'PUT',
        url: `/content-manager/collection-types/${COLLECTION_UID}/${article.documentId}`,
        body: { title: 'Updated' },
      });

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toMatchObject({ name: 'NotFoundError' });
    });

    test('clone returns 404', async () => {
      const article = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        COLLECTION_UID,
        'create',
        { data: { title: 'Draft' } }
      );
      await deleteDocumentBefore(COLLECTION_UID, 'clone');

      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${COLLECTION_UID}/clone/${article.documentId}`,
        body: { title: 'Clone' },
      });

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toMatchObject({ name: 'NotFoundError' });
    });
  });

  describe('Single types', () => {
    test('update returns 404', async () => {
      await documents(ctx.server, SINGLE_UID, 'create', { data: { title: 'Draft' } });
      await deleteDocumentBefore(SINGLE_UID, 'update');

      const res = await rq({
        method: 'PUT',
        url: `/content-manager/single-types/${SINGLE_UID}`,
        body: { title: 'Updated' },
      });

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toMatchObject({ name: 'NotFoundError' });
    });

    test('publish returns 404', async () => {
      await documents(ctx.server, SINGLE_UID, 'create', { data: { title: 'Draft' } });
      await deleteDocumentBefore(SINGLE_UID, 'publish');

      const res = await rq({
        method: 'POST',
        url: `/content-manager/single-types/${SINGLE_UID}/actions/publish`,
        body: { title: 'Published' },
      });

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toMatchObject({ name: 'NotFoundError' });
    });
  });
});
