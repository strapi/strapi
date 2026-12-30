/**
 * The List View of a content type without Draft & Publish counts the same related Draft & Publish
 * entries as its Edit View, including those that have no published version yet (issue #29211).
 */
import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const tagUid: UID.ContentType = 'api::tag.tag';
const articleUid: UID.ContentType = 'api::article.article';

const tagModel = {
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
    articles: { type: 'relation', relation: 'manyToMany', target: articleUid, mappedBy: 'tags' },
  },
};

const articleModel = {
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    tags: { type: 'relation', relation: 'manyToMany', target: tagUid, inversedBy: 'articles' },
  },
};

describe('List View of a type without Draft & Publish, with relations to a Draft & Publish type', () => {
  let rq: Rq;
  const tags: Record<string, { id: Data.ID; documentId: Data.DocumentID }> = {};

  const create = async (uid: UID.ContentType, body: Record<string, unknown>) => {
    const res = await rq({ method: 'POST', url: `/content-manager/collection-types/${uid}`, body });
    expect(res.statusCode).toBe(201);
    return res.body.data;
  };

  const countsByName = async (uid: UID.ContentType, nameField: string, relationField: string) => {
    const res = await rq({ method: 'GET', url: `/content-manager/collection-types/${uid}` });
    expect(res.statusCode).toBe(200);
    return Object.fromEntries(
      res.body.results.map((row: Record<string, unknown>) => [row[nameField], row[relationField]])
    );
  };

  beforeAll(async () => {
    const ctx = await setupApp({
      name: 'cm-api-list-view-relations-non-dp',
      scaffold(app) {
        scaffoldContentType(app, tagModel);
        scaffoldContentType(app, articleModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    for (const name of ['winter-sale', 'spring-sale', 'unused-tag']) {
      tags[name] = await create(tagUid, { name });
    }

    // Saved, never published
    await create(articleUid, { title: 'Winter sale guide', tags: [tags['winter-sale'].id] });

    // Published: it has a draft and a published version
    const published = await create(articleUid, {
      title: 'Spring sale guide',
      tags: [tags['winter-sale'].id, tags['spring-sale'].id],
    });
    const publishRes = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${articleUid}/${published.documentId}/actions/publish`,
    });
    expect(publishRes.statusCode).toBe(200);
  });

  afterAll(stopAllServers);

  test('counts the related entries the Edit View lists, once each', async () => {
    const counts = await countsByName(tagUid, 'name', 'articles');

    // Not 1 (published versions only) and not 3 (both versions of the published article)
    expect(counts).toEqual({
      'winter-sale': { count: 2 },
      'spring-sale': { count: 1 },
      'unused-tag': { count: 0 },
    });

    const editView = await rq({
      method: 'GET',
      url: `/content-manager/relations/${tagUid}/${tags['winter-sale'].documentId}/articles`,
    });
    expect(editView.body.pagination.total).toBe(2);
  });

  test('keeps the counts of the Draft & Publish type', async () => {
    expect(await countsByName(articleUid, 'title', 'tags')).toEqual({
      'Winter sale guide': { count: 1 },
      'Spring sale guide': { count: 2 },
    });
  });
});
