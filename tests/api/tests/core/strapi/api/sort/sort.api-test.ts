import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type TestApp } from '../../../../helpers';
import {
  createFixtures,
  sanitizeFixtures,
  scaffoldFixtures,
  type Fixture,
} from '../../utils/fixtures';
import { asRq, type Rq } from '../../utils/rq';

const TAG_UID: UID.ContentType = 'api::tag.tag';
const CATEGORY_UID: UID.ContentType = 'api::category.category';
const ARTICLE_UID: UID.ContentType = 'api::article.article';

let ctx: TestApp;
let data: { tag: Fixture[]; category: Fixture[]; article: Fixture[] };
let rq: Rq;

const cat = (letter: string) => {
  return data.category.find((c) => c.name.toLowerCase().endsWith(letter))!;
};

const article = (letter: string) => {
  return data.article.find((a) => a.title.toLowerCase().endsWith(letter))!;
};

const expectArticle = (letter: string) => {
  const { id, title } = article(letter);

  return {
    id,
    title,
    documentId: expect.any(String),
    publishedAt: expect.anything(),
    updatedAt: expect.anything(),
    createdAt: expect.anything(),
  };
};

const schemas: {
  contentTypes: Record<'tag' | 'category' | 'article', ContentTypeDefinition>;
} = {
  contentTypes: {
    tag: {
      options: {
        populateCreatorFields: true,
      },
      attributes: {
        name: {
          type: 'string',
        },
      },
      displayName: 'Tag',
      singularName: 'tag',
      pluralName: 'tags',
      description: '',
    },
    category: {
      options: {
        populateCreatorFields: true,
      },
      attributes: {
        name: {
          type: 'string',
        },
        tags: {
          type: 'relation',
          relation: 'oneToMany',
          target: 'api::tag.tag',
        },
      },
      displayName: 'Categories',
      singularName: 'category',
      pluralName: 'categories',
      description: '',
    },
    article: {
      options: {
        populateCreatorFields: true,
      },
      attributes: {
        title: {
          type: 'string',
        },
        categories: {
          type: 'relation',
          relation: 'oneToMany',
          target: 'api::category.category',
        },
        primary: {
          type: 'relation',
          relation: 'oneToOne',
          target: 'api::category.category',
        },
        relatedArticles: {
          type: 'relation',
          relation: 'manyToMany',
          target: 'api::article.article',
        },
      },
      displayName: 'Article',
      singularName: 'article',
      pluralName: 'articles',
      description: '',
    },
  },
};

const fixtures = {
  category: (fixtures: { tag: Fixture[] }) => [
    {
      name: 'Category A',
      tags: fixtures.tag.filter((tag) => tag.name.endsWith('B')).map((cat) => cat.id),
    },
    {
      name: 'Category C',
      tags: fixtures.tag
        .filter((tag) => tag.name.endsWith('D') || tag.name.endsWith('A'))
        .map((cat) => cat.id),
    },
    {
      name: 'Category B',
      tags: fixtures.tag.filter((tag) => tag.name.endsWith('C')).map((cat) => cat.id),
    },
    {
      name: 'Category D',
      tags: fixtures.tag.filter((tag) => tag.name.endsWith('A')).map((cat) => cat.id),
    },
  ],
  tag: [{ name: 'Tag A' }, { name: 'Tag B' }, { name: 'Tag C' }, { name: 'Tag D' }],
  articles(fixtures: { category: Fixture[] }) {
    return [
      {
        title: 'Article A',
        categories: fixtures.category.filter((cat) => cat.name.endsWith('B')).map((cat) => cat.id),
      },
      {
        title: 'Article C',
        categories: fixtures.category.filter((cat) => cat.name.endsWith('D')).map((cat) => cat.id),
      },
      {
        title: 'Article D',
        categories: fixtures.category
          .filter((cat) => cat.name.endsWith('A') || cat.name.endsWith('D'))
          .map((cat) => cat.id),
      },
      {
        title: 'Article B',
        categories: fixtures.category
          .filter((cat) => cat.name.endsWith('C') || cat.name.endsWith('D'))
          .map((cat) => cat.id),
      },
    ];
  },
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-sort-sort',
    scaffold(app) {
      scaffoldFixtures(app);
      Object.values(schemas.contentTypes).forEach((contentType) =>
        scaffoldContentType(app, contentType)
      );
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  const tag = await createFixtures(ctx.server, TAG_UID, fixtures.tag);
  const category = await createFixtures(ctx.server, CATEGORY_UID, fixtures.category({ tag }));
  const articles = await createFixtures(ctx.server, ARTICLE_UID, fixtures.articles({ category }));

  rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
  data = {
    tag: await sanitizeFixtures(ctx.server, TAG_UID, tag),
    category: await sanitizeFixtures(ctx.server, CATEGORY_UID, category),
    article: await sanitizeFixtures(ctx.server, ARTICLE_UID, articles),
  };
});

afterAll(stopAllServers);

/**
 * Article(A) -> Categories(B)
 * Article(B) -> Categories(C, D)
 * Article(C) -> Categories(D)
 * Article(D) -> Categories(A, D)
 *
 * Category(A) -> Tags(B)
 * Category(B) -> Tags(C)
 * Category(C) -> Tags(A, D)
 * Category(D) -> Tags(A)
 *
 * 1 - Article(A) -> Categories(B) -> Tags(C)
 * 4 - Article(B) -> Categories(C, D) -> Tags(A, D)
 * 2 - Article(C) -> Categories(D) -> Tags(A)
 * 3 - Article(D) -> Categories(A, D) -> Tags(A, B)
 */
describe('Sort', () => {
  test('Regular sort', async () => {
    const res = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: { sort: 'title' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(4);

    expect(res.body.data).toMatchObject([
      expectArticle('a'),
      expectArticle('b'),
      expectArticle('c'),
      expectArticle('d'),
    ]);
  });

  test('Deep Sort (1st level)', async () => {
    const res = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: { sort: 'categories.name', populate: 'categories' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(4);

    expect(res.body.data).toMatchObject([
      { ...expectArticle('d'), categories: [cat('a'), cat('d')] },
      { ...expectArticle('a'), categories: [cat('b')] },
      { ...expectArticle('b'), categories: [cat('c'), cat('d')] },
      { ...expectArticle('c'), categories: [cat('d')] },
    ]);
  });

  test('Deep Sort (2nd level)', async () => {
    const res = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: { sort: 'categories.tags.name', populate: 'categories.tags' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(4);

    expect(res.body.data).toMatchObject([
      { ...expectArticle('c'), categories: [cat('d')] },
      { ...expectArticle('d'), categories: [cat('a'), cat('d')] },
      { ...expectArticle('b'), categories: [cat('c'), cat('d')] },
      { ...expectArticle('a'), categories: [cat('b')] },
    ]);
  });

  test('Deep sort (2nd level) + Regular sort', async () => {
    const res = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: { sort: ['categories.name:desc', 'title:asc'], populate: 'categories' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(4);

    expect(res.body.data).toMatchObject([
      { ...expectArticle('b'), categories: [cat('c'), cat('d')] },
      { ...expectArticle('c'), categories: [cat('d')] },
      { ...expectArticle('d'), categories: [cat('a'), cat('d')] },
      { ...expectArticle('a'), categories: [cat('b')] },
    ]);
  });

  test('2 Deep Sort (2nd level + 1st level)', async () => {
    const res = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: { sort: ['categories.tags.name', 'categories.name'], populate: 'categories.tags' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(4);

    expect(res.body.data).toMatchObject([
      { ...expectArticle('d'), categories: [cat('a'), cat('d')] },
      { ...expectArticle('b'), categories: [cat('c'), cat('d')] },
      { ...expectArticle('c'), categories: [cat('d')] },
      { ...expectArticle('a'), categories: [cat('b')] },
    ]);
  });

  test('Deep sort (2st level) + Pagination (start/limit)', async () => {
    const res = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: {
        sort: 'categories.tags.name',
        pagination: { start: 1, limit: 2 },
        populate: 'categories.tags',
      },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2);

    expect(res.body.data).toMatchObject([
      { ...expectArticle('d'), categories: [cat('a'), cat('d')] },
      { ...expectArticle('b'), categories: [cat('c'), cat('d')] },
    ]);
  });

  test('Deep sort (1st level) + Pagination (page/pageSize)', async () => {
    const pageSize = 3;

    const page1 = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: { sort: 'categories.name', populate: 'categories', pagination: { pageSize, page: 1 } },
    });

    const page2 = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: { sort: 'categories.name', populate: 'categories', pagination: { pageSize, page: 2 } },
    });

    expect(page1.status).toBe(200);
    expect(page1.body.data.length).toBe(3);

    expect(page2.status).toBe(200);
    expect(page2.body.data.length).toBe(1);

    // Page 1
    expect(page1.body.data).toMatchObject([
      { ...expectArticle('d'), categories: [cat('a'), cat('d')] },
      { ...expectArticle('a'), categories: [cat('b')] },
      { ...expectArticle('b'), categories: [cat('c'), cat('d')] },
    ]);

    expect(page1.body.meta).toMatchObject({
      pagination: { page: 1, pageSize, pageCount: 2, total: 4 },
    });

    // Page 2
    expect(page2.body.data).toMatchObject([{ ...expectArticle('c'), categories: [cat('d')] }]);

    expect(page2.body.meta).toMatchObject({
      pagination: { page: 2, pageSize, pageCount: 2, total: 4 },
    });
  });

  test('Deep sort (1st level) + Filters', async () => {
    const res = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: {
        sort: ['categories.name:ASC', 'title:DESC'],
        filters: { title: { $ne: 'Article B' } },
      },
    });

    expect(res.body.data).toMatchObject([
      { ...expectArticle('d') },
      { ...expectArticle('a') },
      { ...expectArticle('c') },
    ]);
  });

  // This one will fail because we don't support deep sort with deep filter
  // The where and orderBy will be applied to two different joins (instead of a single one), impacting the results
  test.skip('Deep sort (1st level) + Deep filters (1st level)', async () => {
    const res = await rq.get(`/${schemas.contentTypes.article.pluralName}`, {
      qs: {
        sort: ['categories.name:ASC', 'title:DESC'],
        filters: { categories: { name: { $ne: 'Category C' } } },
      },
    });

    expect(res.body.data).toMatchObject([
      { ...expectArticle('d') },
      { ...expectArticle('a') },
      { ...expectArticle('c') },
      { ...expectArticle('b') },
    ]);
  });

  test('Update + Deep sort (1st level) should ignore the sort', async () => {
    const articleToModify = article('a');

    const res = await rq.put(
      `/${schemas.contentTypes.article.pluralName}/${articleToModify.documentId}`,
      {
        body: { data: { primary: cat('d').id } },
        qs: {
          sort: 'categories.name',
          populate: 'categories',
        },
      }
    );

    expect(res.status).toBe(200);

    expect(res.body.data).toMatchObject({ ...expectArticle('a'), categories: [cat('b')] });
  });

  test('Delete + Deep sort (1st level) should ignore the sort', async () => {
    const articleToDelete = article('a');

    const res = await rq.delete(
      `/${schemas.contentTypes.article.pluralName}/${articleToDelete.documentId}`,
      {
        qs: {
          sort: 'categories.name',
          populate: 'categories',
        },
      }
    );

    expect(res.status).toBe(204);
    expect(res.body?.data).toBeUndefined();
  });
});
