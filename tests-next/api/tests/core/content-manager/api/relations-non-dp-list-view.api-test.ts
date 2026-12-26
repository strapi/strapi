/**
 * The Content Manager list view must count draft relation entries for a
 * non-Draft & Publish content type whose relation targets a Draft & Publish
 * content type. It used to default the status filter to "published", so
 * draft-only targets were hidden from relation counts.
 */
import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const articleUid: UID.ContentType = 'api::article.article';
const tagUid: UID.ContentType = 'api::tag.tag';

const articleModel: ContentTypeDefinition = {
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
  draftAndPublish: true,
  attributes: {
    title: {
      type: 'string',
    },
    tags: {
      type: 'relation',
      relation: 'manyToMany',
      target: tagUid,
      mappedBy: 'articles',
    },
  },
};

const tagModel: ContentTypeDefinition = {
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
  draftAndPublish: false,
  attributes: {
    name: {
      type: 'string',
    },
    articles: {
      type: 'relation',
      relation: 'manyToMany',
      target: articleUid,
      inversedBy: 'tags',
    },
  },
};

describe('non-DP list view relation counts with DP targets', () => {
  let rq: Rq;

  const createTag = async (name: string) => {
    const res = await rq.post(`/content-manager/collection-types/${tagUid}`, {
      body: { name },
    });
    expect(res.statusCode).toBe(201);
    return res.body.data;
  };

  const createArticle = async (title: string, tagDocumentIds: string[]) => {
    const res = await rq.post(`/content-manager/collection-types/${articleUid}`, {
      body: { title, tags: tagDocumentIds },
    });
    expect(res.statusCode).toBe(201);
    return res.body.data;
  };

  const publishArticle = async (documentId: string) => {
    const res = await rq.post(
      `/content-manager/collection-types/${articleUid}/${documentId}/actions/publish`
    );
    expect(res.statusCode).toBe(200);
  };

  const getTagList = async (): Promise<
    Array<{ documentId: string; articles: { count: number } }>
  > => {
    const res = await rq.get(`/content-manager/collection-types/${tagUid}`, {
      qs: { page: 1, pageSize: 10 },
    });
    expect(res.statusCode).toBe(200);
    return res.body.results;
  };

  const getTagRelationCount = async (documentId: string) => {
    const tags = await getTagList();
    return tags.find((tag) => tag.documentId === documentId)?.articles.count;
  };

  beforeAll(async () => {
    const ctx = await setupApp({
      name: 'cm-api-relations-non-dp-list-view',
      scaffold(app) {
        scaffoldContentType(app, articleModel);
        scaffoldContentType(app, tagModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('counts draft relation entries in the list view', async () => {
    const draftOnlyTag = await createTag('draft-only');
    const mixedTag = await createTag('mixed');

    await createArticle('draft-only article', [draftOnlyTag.documentId]);
    await createArticle('second draft-only article', [mixedTag.documentId]);

    const publishedArticle = await createArticle('published article', [mixedTag.documentId]);
    await publishArticle(publishedArticle.documentId);

    expect(await getTagRelationCount(draftOnlyTag.documentId)).toBe(1);
    expect(await getTagRelationCount(mixedTag.documentId)).toBe(2);
  });

  test('uses the same counts as the edit view relation endpoint', async () => {
    const draftOnlyTag = await createTag('edit-view-draft-only');
    const mixedTag = await createTag('edit-view-mixed');

    await createArticle('edit-view draft article', [draftOnlyTag.documentId]);
    await createArticle('edit-view mixed draft', [mixedTag.documentId]);

    const publishedArticle = await createArticle('edit-view mixed published', [
      mixedTag.documentId,
    ]);
    await publishArticle(publishedArticle.documentId);

    const draftOnlyRelations = await rq.get(
      `/content-manager/relations/${tagUid}/${draftOnlyTag.documentId}/articles`
    );
    expect(draftOnlyRelations.statusCode).toBe(200);
    expect(draftOnlyRelations.body.results).toHaveLength(1);

    const mixedRelations = await rq.get(
      `/content-manager/relations/${tagUid}/${mixedTag.documentId}/articles`
    );
    expect(mixedRelations.statusCode).toBe(200);
    expect(mixedRelations.body.results).toHaveLength(2);

    expect(await getTagRelationCount(draftOnlyTag.documentId)).toBe(1);
    expect(await getTagRelationCount(mixedTag.documentId)).toBe(2);
  });
});
