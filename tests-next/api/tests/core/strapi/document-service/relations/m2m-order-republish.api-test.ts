/**
 * M2M relation order must be preserved on the published version after reordering
 * relations in the draft and re-publishing the owning entry.
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createTestInTransaction, scaffoldDatabaseReset } from '../../utils/db-reset';
import type { Fixture } from '../../utils/fixtures';

let ctx: TestApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const CATEGORY_UID: UID.ContentType = 'api::category.category';

const categoryModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    articles: {
      type: 'relation',
      relation: 'manyToMany',
      target: ARTICLE_UID,
      mappedBy: 'categories',
    },
  },
  draftAndPublish: true,
  displayName: 'Category',
  singularName: 'category',
  pluralName: 'categories',
};

const articleModel: ContentTypeDefinition = {
  attributes: {
    title: { type: 'string' },
    categories: {
      type: 'relation',
      relation: 'manyToMany',
      target: CATEGORY_UID,
      inversedBy: 'articles',
    },
  },
  draftAndPublish: true,
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
};

const publishCategory = async (name: string) => {
  const category = await documents<{ documentId: Data.DocumentID }>(
    ctx.server,
    CATEGORY_UID,
    'create',
    { data: { name } }
  );
  await documents(ctx.server, CATEGORY_UID, 'publish', { documentId: category.documentId });
  return category.documentId;
};

const getPublishedCategoryNames = async (documentId: Data.DocumentID) => {
  const published = await documents<Fixture>(ctx.server, ARTICLE_UID, 'findOne', {
    documentId,
    status: 'published',
    populate: { categories: true },
  });
  return published.categories.map((c: Fixture) => c.name);
};

const getDraftCategoryNames = async (documentId: Data.DocumentID) => {
  const draft = await documents<Fixture>(ctx.server, ARTICLE_UID, 'findOne', {
    documentId,
    status: 'draft',
    populate: { categories: true },
  });
  return draft.categories.map((c: Fixture) => c.name);
};

const getPublishedArticleTitlesOnCategory = async (categoryDocumentId: Data.DocumentID) => {
  const category = await documents<Fixture>(ctx.server, CATEGORY_UID, 'findOne', {
    documentId: categoryDocumentId,
    status: 'published',
    populate: { articles: true },
  });
  return (category.articles ?? []).map((a: Fixture) => a.title);
};

describe('M2M relation order preserved on re-publish after reorder', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-m2m-order-republish',
      scaffold(app) {
        scaffoldDatabaseReset(app);
        scaffoldContentType(app, categoryModel);
        scaffoldContentType(app, articleModel);
      },
    });
  });

  afterAll(stopAllServers);

  testInTransaction(
    'full-array update: reorder draft then publish -> published matches draft',
    async () => {
      const categoryIds = {
        Alpha: await publishCategory('Alpha'),
        Beta: await publishCategory('Beta'),
        Gamma: await publishCategory('Gamma'),
      };

      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Full-array order test',
          categories: [categoryIds.Beta, categoryIds.Alpha, categoryIds.Gamma],
        },
      });

      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      expect(await getDraftCategoryNames(article.documentId)).toEqual(['Beta', 'Alpha', 'Gamma']);
      expect(await getPublishedCategoryNames(article.documentId)).toEqual([
        'Beta',
        'Alpha',
        'Gamma',
      ]);

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        data: {
          categories: [categoryIds.Alpha, categoryIds.Gamma, categoryIds.Beta],
        },
      });

      expect(await getDraftCategoryNames(article.documentId)).toEqual(['Alpha', 'Gamma', 'Beta']);

      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      expect(await getPublishedCategoryNames(article.documentId)).toEqual([
        'Alpha',
        'Gamma',
        'Beta',
      ]);
      expect(await getDraftCategoryNames(article.documentId)).toEqual(['Alpha', 'Gamma', 'Beta']);
    }
  );

  testInTransaction(
    'connect + position: reorder draft then publish -> published matches draft',
    async () => {
      const categoryIds = {
        Alpha: await publishCategory('Alpha'),
        Beta: await publishCategory('Beta'),
        Gamma: await publishCategory('Gamma'),
      };

      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Connect position order test',
          categories: [categoryIds.Beta, categoryIds.Alpha, categoryIds.Gamma],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        data: {
          categories: {
            connect: [
              { documentId: categoryIds.Alpha, position: { start: true } },
              { documentId: categoryIds.Gamma, position: { after: categoryIds.Alpha } },
              { documentId: categoryIds.Beta, position: { end: true } },
            ],
          },
        },
      });

      expect(await getDraftCategoryNames(article.documentId)).toEqual(['Alpha', 'Gamma', 'Beta']);

      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      expect(await getPublishedCategoryNames(article.documentId)).toEqual([
        'Alpha',
        'Gamma',
        'Beta',
      ]);
      expect(await getDraftCategoryNames(article.documentId)).toEqual(['Alpha', 'Gamma', 'Beta']);
    }
  );

  testInTransaction(
    'connect + position single-item drag then publish -> published matches draft',
    async () => {
      const categoryIds = {
        Alpha: await publishCategory('Alpha'),
        Beta: await publishCategory('Beta'),
        Gamma: await publishCategory('Gamma'),
      };

      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Single drag order test',
          categories: [categoryIds.Beta, categoryIds.Alpha, categoryIds.Gamma],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      // Drag Beta to the end (Alpha -> Gamma -> Beta)
      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        data: {
          categories: {
            connect: [{ documentId: categoryIds.Beta, position: { end: true } }],
          },
        },
      });

      expect(await getDraftCategoryNames(article.documentId)).toEqual(['Alpha', 'Gamma', 'Beta']);

      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      expect(await getPublishedCategoryNames(article.documentId)).toEqual([
        'Alpha',
        'Gamma',
        'Beta',
      ]);
    }
  );

  testInTransaction(
    'multiple reorder/publish cycles keep published in sync with draft',
    async () => {
      const categoryIds = {
        Alpha: await publishCategory('Alpha'),
        Beta: await publishCategory('Beta'),
        Gamma: await publishCategory('Gamma'),
      };

      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Multi-cycle order test',
          categories: [categoryIds.Beta, categoryIds.Alpha, categoryIds.Gamma],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      const cycles = [
        ['Alpha', 'Gamma', 'Beta'],
        ['Gamma', 'Beta', 'Alpha'],
        ['Beta', 'Alpha', 'Gamma'],
      ] as const;

      for (const names of cycles) {
        await documents(ctx.server, ARTICLE_UID, 'update', {
          documentId: article.documentId,
          data: {
            categories: names.map((name) => categoryIds[name]),
          },
        });

        expect(await getDraftCategoryNames(article.documentId)).toEqual([...names]);

        await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

        expect(await getPublishedCategoryNames(article.documentId)).toEqual([...names]);
        expect(await getDraftCategoryNames(article.documentId)).toEqual([...names]);
      }
    }
  );

  testInTransaction(
    'inverse-side article order on category is preserved after owning-side reorder republish',
    async () => {
      const categoryIds = {
        Alpha: await publishCategory('Alpha'),
        Beta: await publishCategory('Beta'),
        Gamma: await publishCategory('Gamma'),
      };

      const firstOnAlpha = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Inverse-first',
          categories: [categoryIds.Alpha],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', {
        documentId: firstOnAlpha.documentId,
      });

      const hub = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Inverse-hub',
          categories: [categoryIds.Beta, categoryIds.Alpha, categoryIds.Gamma],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: hub.documentId });

      const secondOnAlpha = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Inverse-second',
          categories: [categoryIds.Alpha],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', {
        documentId: secondOnAlpha.documentId,
      });

      expect(await getPublishedArticleTitlesOnCategory(categoryIds.Alpha)).toEqual([
        'Inverse-first',
        'Inverse-hub',
        'Inverse-second',
      ]);

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: hub.documentId,
        data: {
          categories: [categoryIds.Alpha, categoryIds.Gamma, categoryIds.Beta],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: hub.documentId });

      expect(await getPublishedCategoryNames(hub.documentId)).toEqual(['Alpha', 'Gamma', 'Beta']);
      expect(await getPublishedArticleTitlesOnCategory(categoryIds.Alpha)).toEqual([
        'Inverse-first',
        'Inverse-hub',
        'Inverse-second',
      ]);
    }
  );

  testInTransaction(
    'related category republish after owning-side reorder does not revert article order',
    async () => {
      const categoryIds = {
        Alpha: await publishCategory('Alpha'),
        Beta: await publishCategory('Beta'),
        Gamma: await publishCategory('Gamma'),
      };

      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Related republish order test',
          categories: [categoryIds.Beta, categoryIds.Alpha, categoryIds.Gamma],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        data: {
          categories: [categoryIds.Alpha, categoryIds.Gamma, categoryIds.Beta],
        },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      expect(await getPublishedCategoryNames(article.documentId)).toEqual([
        'Alpha',
        'Gamma',
        'Beta',
      ]);

      await documents(ctx.server, CATEGORY_UID, 'update', {
        documentId: categoryIds.Alpha,
        data: { name: 'Alpha-updated' },
      });
      await documents(ctx.server, CATEGORY_UID, 'publish', { documentId: categoryIds.Alpha });

      expect(await getPublishedCategoryNames(article.documentId)).toEqual([
        'Alpha-updated',
        'Gamma',
        'Beta',
      ]);
      expect(await getDraftCategoryNames(article.documentId)).toEqual([
        'Alpha-updated',
        'Gamma',
        'Beta',
      ]);
    }
  );
});
