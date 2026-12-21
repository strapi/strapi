/**
 * Publish, unpublish and discard only make sense for content types with
 * Draft & Publish enabled. On a content type without it, these admin
 * endpoints must answer with a client error, not with a server error.
 */
import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const singleTypeUid: UID.ContentType = 'api::non-dp-single.non-dp-single';
const collectionTypeUid: UID.ContentType = 'api::non-dp-collection.non-dp-collection';

const singleTypeModel: ContentTypeDefinition = {
  kind: 'singleType',
  displayName: 'non-dp-single',
  singularName: 'non-dp-single',
  pluralName: 'non-dp-singles',
  draftAndPublish: false,
  attributes: {
    title: {
      type: 'string',
    },
  },
};

const collectionTypeModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'non-dp-collection',
  singularName: 'non-dp-collection',
  pluralName: 'non-dp-collections',
  draftAndPublish: false,
  attributes: {
    title: {
      type: 'string',
    },
  },
};

const expectedError = {
  data: null,
  error: {
    status: 400,
    name: 'ValidationError',
    message: 'Draft and publish is not enabled for this content type',
  },
};

describe('Content Manager publish actions without Draft & Publish', () => {
  let ctx: TestApp;
  let rq: Rq;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-non-dp-publish-actions',
      scaffold(app) {
        scaffoldContentType(app, singleTypeModel);
        scaffoldContentType(app, collectionTypeModel);
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  describe('Single type', () => {
    beforeAll(async () => {
      const res = await rq({
        method: 'PUT',
        url: `/content-manager/single-types/${singleTypeUid}`,
        body: { title: 'Home' },
      });

      expect(res.statusCode).toBe(200);
    });

    test.each(['publish', 'unpublish', 'discard'])('%s answers with a 400', async (action) => {
      const res = await rq({
        method: 'POST',
        url: `/content-manager/single-types/${singleTypeUid}/actions/${action}`,
        body: {},
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject(expectedError);
    });

    test('publish does not save the request data', async () => {
      const res = await rq({
        method: 'POST',
        url: `/content-manager/single-types/${singleTypeUid}/actions/publish`,
        body: { title: 'Changed' },
      });

      expect(res.statusCode).toBe(400);

      const document = await documents<{ title: string }>(ctx.server, singleTypeUid, 'findFirst');
      expect(document.title).toBe('Home');
    });
  });

  describe('Collection type', () => {
    let documentId: Data.DocumentID;

    beforeAll(async () => {
      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${collectionTypeUid}`,
        body: { title: 'Entry' },
      });

      expect(res.statusCode).toBe(201);
      documentId = res.body.data.documentId;
    });

    test('publish of a new document answers with a 400', async () => {
      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${collectionTypeUid}/actions/publish`,
        body: { title: 'New entry' },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject(expectedError);
      expect(await documents(ctx.server, collectionTypeUid, 'count', {})).toBe(1);
    });

    test.each(['publish', 'unpublish', 'discard'])('%s answers with a 400', async (action) => {
      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${collectionTypeUid}/${documentId}/actions/${action}`,
        body: {},
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject(expectedError);
    });

    test.each(['bulkPublish', 'bulkUnpublish'])('%s answers with a 400', async (action) => {
      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${collectionTypeUid}/actions/${action}`,
        body: { documentIds: [documentId] },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject(expectedError);
    });
  });
});
