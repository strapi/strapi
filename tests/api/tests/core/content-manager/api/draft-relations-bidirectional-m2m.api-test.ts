import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const TAG_UID: UID.ContentType = 'api::tag.tag';

let ctx: TestApp;
let rq: Rq;

const tagModel = {
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
  draftAndPublish: true,
  attributes: {
    name: { type: 'string' },
    // The other sides the old builder (Content-Type Builder) added for the article's
    // targetAttributes: they make `tags` a bidirectional manyToMany
    articles: {
      type: 'relation',
      relation: 'manyToMany',
      target: ARTICLE_UID,
      mappedBy: 'tags',
    },
    articlesMo: {
      type: 'relation',
      relation: 'oneToMany',
      target: ARTICLE_UID,
      mappedBy: 'category',
    },
  },
};

const articleModel = {
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    tags: {
      type: 'relation',
      relation: 'manyToMany',
      target: TAG_UID,
      inversedBy: 'articles',
    },
    category: {
      type: 'relation',
      relation: 'manyToOne',
      target: TAG_UID,
      inversedBy: 'articlesMo',
    },
  },
};

describe('CM API - countDraftRelations draft vs published relation targets', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-draft-relations-bidirectional-m2m',
      scaffold(app) {
        scaffoldContentType(app, tagModel);
        scaffoldContentType(app, articleModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('returns 0 when bidirectional M2M links use draft rows of published entries', async () => {
    const {
      body: {
        data: { documentId: tagDocumentId },
      },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}`,
      body: { name: 'Published tag' },
    });

    await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}/${tagDocumentId}/actions/publish`,
    });

    const {
      body: { data: draftTagRow },
    } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${TAG_UID}/${tagDocumentId}`,
      qs: { status: 'draft' },
    });

    const {
      body: { data: article },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${ARTICLE_UID}`,
      body: {
        title: 'Article',
        tags: [draftTagRow.id],
      },
    });
    // The old test never checked the link: an article without it counts 0 too
    expect(article.tags).toMatchObject({ count: 1 });

    const { body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${ARTICLE_UID}/${article.documentId}/actions/countDraftRelations`,
    });

    expect(body.data.unpublishedRelations).toBe(0);
    expect(body.data.draftM2mLinks).toBe(0);
  });

  test('returns 0 when manyToOne links use draft rows of published entries', async () => {
    const {
      body: {
        data: { documentId: tagDocumentId },
      },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}`,
      body: { name: 'Published category' },
    });

    await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}/${tagDocumentId}/actions/publish`,
    });

    const {
      body: { data: draftTagRow },
    } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${TAG_UID}/${tagDocumentId}`,
      qs: { status: 'draft' },
    });

    const {
      body: { data: article },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${ARTICLE_UID}`,
      body: {
        title: 'Article',
        category: draftTagRow.id,
      },
    });
    // The old test never checked the link: an article without it counts 0 too
    expect(article.category).toMatchObject({ count: 1 });

    const { body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${ARTICLE_UID}/${article.documentId}/actions/countDraftRelations`,
    });

    expect(body.data.unpublishedRelations).toBe(0);
    expect(body.data.draftM2mLinks).toBe(0);
  });

  const createDraftLinkedByPublishedId = async () => {
    const {
      body: {
        data: { documentId: tagDocumentId },
      },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}`,
      body: { name: 'Published tag' },
    });

    const {
      body: { data: publishedTag },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}/${tagDocumentId}/actions/publish`,
    });

    const {
      body: { data: draftTagRow },
    } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${TAG_UID}/${tagDocumentId}`,
      qs: { status: 'draft' },
    });

    const {
      body: { data: article },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${ARTICLE_UID}`,
      body: {
        title: 'Article',
        tags: [publishedTag.id],
      },
    });

    return { tagDocumentId, draftTagRow, article };
  };

  const getDraftArticleTags = async (documentId: Data.DocumentID) => {
    const articleRow = await queryDb<{ tags: Array<{ id: Data.ID }> }>(
      ctx.server,
      ARTICLE_UID,
      'findOne',
      { where: { documentId, publishedAt: null }, populate: ['tags'] }
    );

    return articleRow.tags;
  };

  test('links the draft row of a published entry given by its published id', async () => {
    const { draftTagRow, article } = await createDraftLinkedByPublishedId();

    expect(article.tags).toMatchObject({ count: 1 });
    expect(await getDraftArticleTags(article.documentId)).toMatchObject([{ id: draftTagRow.id }]);

    const { body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${ARTICLE_UID}/${article.documentId}/actions/countDraftRelations`,
    });

    expect(body.data.unpublishedRelations).toBe(0);
    expect(body.data.draftM2mLinks).toBe(0);
  });

  test('keeps the link of a draft given a published id once the entry is unpublished', async () => {
    const { tagDocumentId, draftTagRow, article } = await createDraftLinkedByPublishedId();

    const unpublish = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}/${tagDocumentId}/actions/unpublish`,
      body: {},
    });
    expect(unpublish.status).toBe(200);

    expect(await getDraftArticleTags(article.documentId)).toMatchObject([{ id: draftTagRow.id }]);

    const { body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${ARTICLE_UID}/${article.documentId}/actions/countDraftRelations`,
    });

    expect(body.data.unpublishedRelations).toBe(0);
    expect(body.data.draftM2mLinks).toBe(1);
  });

  test('counts only draft-only bidirectional M2M links when mixed with published entries', async () => {
    const {
      body: { data: draftTag },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}`,
      body: { name: 'Draft tag' },
    });

    const {
      body: {
        data: { documentId: publishedTagDocumentId },
      },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}`,
      body: { name: 'Published tag' },
    });

    await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}/${publishedTagDocumentId}/actions/publish`,
    });

    const {
      body: { data: publishedTagDraftRow },
    } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${TAG_UID}/${publishedTagDocumentId}`,
      qs: { status: 'draft' },
    });

    const {
      body: { data: article },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${ARTICLE_UID}`,
      body: {
        title: 'Article',
        tags: [draftTag.id, publishedTagDraftRow.id],
      },
    });

    const { body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${ARTICLE_UID}/${article.documentId}/actions/countDraftRelations`,
    });

    expect(body.data.unpublishedRelations).toBe(0);
    expect(body.data.draftM2mLinks).toBe(1);
  });

  test('counts bidirectional M2M separately from manyToOne draft links', async () => {
    const {
      body: { data: draftTag },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}`,
      body: { name: 'Draft tag' },
    });

    const {
      body: { data: article },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${ARTICLE_UID}`,
      body: {
        title: 'Article',
        tags: [draftTag.id],
        category: draftTag.id,
      },
    });

    const { body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${ARTICLE_UID}/${article.documentId}/actions/countDraftRelations`,
    });

    expect(body.data.unpublishedRelations).toBe(1);
    expect(body.data.draftM2mLinks).toBe(1);
  });
});
