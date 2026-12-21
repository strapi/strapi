import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../../helpers';
import { asRq, type Rq } from '../../utils/rq';

const HISTORY_VERSION_UID: UID.ContentType = 'plugin::content-manager.history-version';

const categoryUid: UID.ContentType = 'api::category.category';
const categoryModel: ContentTypeDefinition = {
  draftAndPublish: false,
  singularName: 'category',
  pluralName: 'categories',
  displayName: 'Category',
  kind: 'collectionType',
  attributes: {
    name: {
      type: 'string',
    },
  },
};

const tagUid: UID.ContentType = 'api::tag.tag';
const tagModel: ContentTypeDefinition = {
  draftAndPublish: true,
  singularName: 'tag',
  pluralName: 'tags',
  displayName: 'Tag',
  kind: 'collectionType',
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    name: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
  },
};

const articleUid: UID.ContentType = 'api::article.article';
const articleModel: ContentTypeDefinition = {
  draftAndPublish: true,
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  kind: 'collectionType',
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    title: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    category: {
      type: 'relation',
      relation: 'oneToOne',
      target: categoryUid,
    },
    tags: {
      type: 'relation',
      relation: 'oneToMany',
      target: tagUid,
    },
  },
};

let ctx: TestApp;
// The gated block checks its feature on this server, started in the next beforeAll
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'cm-history-relations',
    scaffold(app) {
      scaffoldContentType(app, categoryModel);
      scaffoldContentType(app, tagModel);
      scaffoldContentType(app, articleModel);
      scaffoldServerScript(app, path.join(__dirname, 'server/history.js'));
    },
  });
});

afterAll(stopAllServers);

/**
 * Records the shape of the relation entries a history version stores,
 * which `getRelationRestoreValue` reads back when restoring the version.
 */
describeIfFeature('cms-content-history', getServer, 'History API - stored relations', () => {
  let rq: Rq;
  let categoryDocumentId: Data.DocumentID;
  let tagDocumentId: Data.DocumentID;
  let articleDocumentId: Data.DocumentID;

  // History rows are written from onCommit after the document write responds.
  // Wait for those hooks before reading, or the row is not there yet.
  const settleHistory = () => runInServer(ctx.server, 'history', 'settleTransactionHooks');

  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const category = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${categoryUid}`,
      body: { name: 'Category 1' },
    });
    expect(category.statusCode).toBe(201);
    categoryDocumentId = category.body.data.documentId;

    const tag = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${tagUid}`,
      body: { name: 'Tag 1' },
    });
    expect(tag.statusCode).toBe(201);
    tagDocumentId = tag.body.data.documentId;

    const article = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${articleUid}`,
      body: { title: 'Article 1', category: categoryDocumentId, tags: [tagDocumentId] },
    });
    expect(article.statusCode).toBe(201);
    articleDocumentId = article.body.data.documentId;

    await settleHistory();
  });

  test('Stores relation entries with a null locale for a non-localized target', async () => {
    const [version] = await queryDb<Array<{ data: Record<string, unknown> }>>(
      ctx.server,
      HISTORY_VERSION_UID,
      'findMany',
      { where: { contentType: articleUid, relatedDocumentId: articleDocumentId } }
    );

    expect(version.data.category).toEqual({
      documentId: categoryDocumentId,
      locale: null,
      publishedAt: expect.any(String),
    });
    expect(version.data.tags).toEqual([
      {
        documentId: tagDocumentId,
        locale: 'en',
        publishedAt: null,
      },
    ]);
  });

  test('Restores relations to a localized and a non-localized target', async () => {
    const versions = await rq({
      method: 'GET',
      url: `/content-manager/history-versions?contentType=${articleUid}&documentId=${articleDocumentId}&locale=en`,
    });

    const res = await rq({
      method: 'PUT',
      url: `/content-manager/history-versions/${versions.body.data.at(-1).id}/restore`,
      body: { contentType: articleUid },
    });
    const restoredDocument = await documents<{
      category: { documentId: Data.DocumentID };
      tags: Array<{ documentId: Data.DocumentID }>;
    }>(ctx.server, articleUid, 'findOne', {
      documentId: articleDocumentId,
      populate: ['category', 'tags'],
    });

    expect(res.statusCode).toBe(200);
    expect(restoredDocument.category.documentId).toBe(categoryDocumentId);
    expect(restoredDocument.tags.map((tag) => tag.documentId)).toEqual([tagDocumentId]);
  });
});
