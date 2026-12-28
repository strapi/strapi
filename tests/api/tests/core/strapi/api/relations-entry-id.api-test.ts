/**
 * Relations given by the id of an entry (not its documentId) link the entry of its document with
 * the status of the entry written: a draft links the draft entry, even when the id is the one of
 * the published entry, which REST answers by default.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createContentAPIClient, setupApp, type Client, type TestApp } from '../../../helpers';

const TAG_UID: UID.ContentType = 'api::tag.tag';
const ARTICLE_UID: UID.ContentType = 'api::article.article';

let ctx: TestApp;
let api: Client;

const populate = { tags: true, mainTag: true, block: { populate: ['tag'] } };

type Entry = { id: Data.ID; documentId: Data.DocumentID };

/** A published tag: REST answers its published entry. Also returns its draft entry. */
const createPublishedTag = async (name: string) => {
  const created = await api.post('/tags', { body: { data: { name } } });
  expect(created.status).toBe(201);
  const published: Entry = created.body.data;

  const { body } = await api.get(`/tags/${published.documentId}`, { query: { status: 'draft' } });
  const draft: Entry = body.data;

  expect(draft.id).not.toBe(published.id);

  return { published, draft };
};

const createDraftArticle = async (data: Record<string, unknown>) => {
  const { status, body } = await api.post('/articles', {
    query: { status: 'draft' },
    body: { data: { title: 'Article', ...data } },
  });
  expect(status).toBe(201);
  return body.data as Entry;
};

const updateDraftArticle = async (documentId: Data.DocumentID, data: Record<string, unknown>) => {
  const { status } = await api.put(`/articles/${documentId}`, {
    query: { status: 'draft' },
    body: { data },
  });
  expect(status).toBe(200);
};

const getArticle = async (documentId: Data.DocumentID, status: 'draft' | 'published') => {
  const { body } = await api.get(`/articles/${documentId}`, { query: { status, populate } });
  return body.data;
};

const tagIds = (tags: Entry[]) => tags.map((tag) => tag.id);

// The links stored on the draft row, including those to published entries that REST leaves out
const getStoredDraftTagIds = async (documentId: Data.DocumentID) => {
  const row = await queryDb<{ tags: Entry[] }>(ctx.server, ARTICLE_UID, 'findOne', {
    where: { documentId, publishedAt: null },
    populate: ['tags'],
  });
  return tagIds(row.tags);
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-relations-entry-id',
    scaffold(app) {
      scaffoldComponent(app, {
        uid: 'shared.tag-link',
        attributes: {
          tag: { type: 'relation', relation: 'oneToOne', target: TAG_UID },
        },
      });
      scaffoldContentType(app, {
        singularName: 'tag',
        draftAndPublish: true,
        attributes: {
          name: { type: 'string' },
          articles: {
            type: 'relation',
            relation: 'manyToMany',
            target: ARTICLE_UID,
            mappedBy: 'tags',
          },
        },
      });
      scaffoldContentType(app, {
        singularName: 'article',
        draftAndPublish: true,
        attributes: {
          title: { type: 'string' },
          tags: {
            type: 'relation',
            relation: 'manyToMany',
            target: TAG_UID,
            inversedBy: 'articles',
          },
          mainTag: { type: 'relation', relation: 'manyToOne', target: TAG_UID },
          block: { type: 'component', component: 'shared.tag-link' },
        },
      });
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  api = createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
});

afterAll(stopAllServers);

describe('Relations given by entry id', () => {
  test('a draft given a published id links the draft entry', async () => {
    const tag = await createPublishedTag('Published');

    const article = await createDraftArticle({
      tags: [tag.published.id],
      mainTag: tag.published.id,
      block: { tag: tag.published.id },
    });

    const draft = await getArticle(article.documentId, 'draft');
    expect(tagIds(draft.tags)).toEqual([tag.draft.id]);
    expect(draft.mainTag.id).toBe(tag.draft.id);
    expect(draft.block.tag.id).toBe(tag.draft.id);
  });

  test('connect, positions and disconnect given by published id apply to the draft entries', async () => {
    const first = await createPublishedTag('First');
    const second = await createPublishedTag('Second');

    const article = await createDraftArticle({ tags: { connect: [{ id: first.published.id }] } });

    await updateDraftArticle(article.documentId, {
      tags: { connect: [{ id: second.published.id, position: { before: first.published.id } }] },
    });
    expect(tagIds((await getArticle(article.documentId, 'draft')).tags)).toEqual([
      second.draft.id,
      first.draft.id,
    ]);

    await updateDraftArticle(article.documentId, {
      tags: { disconnect: [first.published.id] },
    });
    expect(tagIds((await getArticle(article.documentId, 'draft')).tags)).toEqual([second.draft.id]);
  });

  test('disconnect given a published id also removes a stored link to the published entry', async () => {
    const tag = await createPublishedTag('Stale link');
    const article = await createDraftArticle({ tags: [tag.draft.id] });

    await queryDb(ctx.server, ARTICLE_UID, 'update', {
      where: { documentId: article.documentId, publishedAt: null },
      data: { tags: { connect: [{ id: tag.published.id }] } },
    });
    const stored = await getStoredDraftTagIds(article.documentId);
    expect(stored).toHaveLength(2);
    expect(stored).toEqual(expect.arrayContaining([tag.draft.id, tag.published.id]));

    await updateDraftArticle(article.documentId, { tags: { disconnect: [tag.published.id] } });

    expect(await getStoredDraftTagIds(article.documentId)).toEqual([]);
  });

  test('disconnect given a published id removes the draft link when no other link is stored', async () => {
    const tag = await createPublishedTag('Draft link only');
    const article = await createDraftArticle({ tags: [tag.draft.id] });

    await updateDraftArticle(article.documentId, { tags: { disconnect: [tag.published.id] } });

    expect(await getStoredDraftTagIds(article.documentId)).toEqual([]);
  });

  test('unpublishing the target keeps the link of a draft given its published id', async () => {
    const tag = await createPublishedTag('Unpublished later');

    const article = await createDraftArticle({
      tags: [tag.published.id],
      mainTag: tag.published.id,
    });

    await documents(ctx.server, TAG_UID, 'unpublish', { documentId: tag.published.documentId });

    const draft = await getArticle(article.documentId, 'draft');
    expect(tagIds(draft.tags)).toEqual([tag.draft.id]);
    expect(draft.mainTag.id).toBe(tag.draft.id);
  });

  test('publishing links the published entry, whichever entry id was given', async () => {
    const fromDraftId = await createPublishedTag('Given by draft id');
    const fromPublishedId = await createPublishedTag('Given by published id');

    const { status, body } = await api.post('/articles', {
      body: {
        data: {
          title: 'Published article',
          tags: [fromDraftId.draft.id],
          mainTag: fromPublishedId.published.id,
        },
      },
    });
    expect(status).toBe(201);

    const published = await getArticle(body.data.documentId, 'published');
    expect(tagIds(published.tags)).toEqual([fromDraftId.published.id]);
    expect(published.mainTag.id).toBe(fromPublishedId.published.id);

    const draft = await getArticle(body.data.documentId, 'draft');
    expect(tagIds(draft.tags)).toEqual([fromDraftId.draft.id]);
    expect(draft.mainTag.id).toBe(fromPublishedId.draft.id);
  });
});
