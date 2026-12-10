import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  seed,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const articleUid: UID.ContentType = 'api::article.article';
const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'articles',
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  description: '',
  draftAndPublish: true,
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
    content: {
      type: 'blocks',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
  },
};

const authorUid: UID.ContentType = 'api::author.author';
const authorModel: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'authors',
  singularName: 'author',
  pluralName: 'authors',
  displayName: 'Author',
  description: '',
  draftAndPublish: false,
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

const tagUid: UID.ContentType = 'api::tag.tag';
const tagModel: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'tags',
  singularName: 'tag',
  pluralName: 'tags',
  displayName: 'Tag',
  description: '',
  draftAndPublish: true,
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    slug: {
      type: 'string',
    },
  },
};

const globalUid: UID.ContentType = 'api::global.global';
const globalModel: ContentTypeDefinition = {
  kind: 'singleType',
  collectionName: 'globals',
  singularName: 'global',
  pluralName: 'globals',
  displayName: 'Global',
  description: '',
  draftAndPublish: true,
  attributes: {
    siteName: {
      type: 'string',
    },
  },
};

type Document = { documentId: Data.DocumentID };
type RecentDocument = { publishedAt: string | null; locale: string; title: string; status: string };

/**
 * Testing the Homepage API endpoints of the Content Manager.
 *
 * The old file booted one app per block. This one boots once, and deletes the documents and
 * locales a block created before the next block, as the old builder cleanup did: "Count
 * Documents" asserts absolute counts.
 */
describe('Homepage API', () => {
  let ctx: TestApp;
  let rq: Rq;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-homepage-admin-homepage',
      scaffold(app) {
        for (const model of [articleModel, globalModel, tagModel, authorModel]) {
          scaffoldContentType(app, model);
        }
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  // The rows the old builder cleanup deleted
  const deleteDocuments = async () => {
    for (const uid of [articleUid, globalUid, tagUid, authorUid]) {
      await queryDb(ctx.server, uid, 'deleteMany', {});
    }
  };

  describe('Recent Documents', () => {
    beforeAll(async () => {
      await seed(ctx.server, {
        locales: [
          { name: 'French', code: 'fr' },
          { name: 'German', code: 'de' },
        ],
      });
    });

    it('requires action param', async () => {
      const response = await rq({
        method: 'GET',
        url: '/content-manager/homepage/recent-documents',
      });

      expect(response.statusCode).toBe(400);
      expect(response.body).toMatchObject({
        error: {
          message: 'Invalid option: expected one of "update"|"publish"',
        },
      });
    });

    /**
     * GET /content-manager/homepage/recent-documents?action=update
     * - Used to display the list of recently updated documents in a widget on the Homepage.
     */
    it('finds the most recently updated documents', async () => {
      // Create a global document so we can update it later
      const globalDoc = await documents<Document>(ctx.server, globalUid, 'create', {
        data: {
          siteName: 'a cool site name',
        },
      });
      await documents(ctx.server, globalUid, 'publish', {
        documentId: globalDoc.documentId,
      });

      /**
       * Create content in different content types. Use a loop with the modulo operator to alternate
       * actions of different kinds, so we can then make sure that the list of recent documents
       * has them all in the right order.
       */
      for (let i = 0; i < 9; i += 1) {
        if (i % 3 === 0) {
          // When index is 0, 3, 6
          await documents(ctx.server, articleUid, 'create', {
            data: {
              title: `Article ${i}`,
              content: [{ type: 'paragraph', children: [{ type: 'text', text: 'Hello world' }] }],
            },
          });
        } else if (i % 3 === 1) {
          // When index is 1, 4, 7
          await documents(ctx.server, globalUid, 'update', {
            documentId: globalDoc.documentId,
            status: 'draft',
            data: {
              siteName: `global-${i}`,
            },
          });
        } else {
          // When index is 2, 5, 8
          await documents(ctx.server, authorUid, 'create', {
            data: {
              name: `author-${i}`,
            },
          });
        }
      }

      const response = await rq({
        method: 'GET',
        url: '/content-manager/homepage/recent-documents?action=update',
      });

      // Assert the response
      expect(response.statusCode).toBe(200);
      expect(response.body.data).toHaveLength(4);
      // Assert the document titles
      expect(response.body.data[0].title).toBe('author-8');
      expect(response.body.data[1].title).toBe('global-7');
      expect(response.body.data[2].title).toBe('Article 6');
      expect(response.body.data[3].title).toBe('author-5');
      // Assert the document content type uids
      expect(response.body.data[0].contentTypeUid).toBe('api::author.author');
      expect(response.body.data[1].contentTypeUid).toBe('api::global.global');
      expect(response.body.data[2].contentTypeUid).toBe('api::article.article');
      expect(response.body.data[3].contentTypeUid).toBe('api::author.author');
      // Assert the document locales: a string for a localized type, null for a non-localized one
      expect(response.body.data[0].locale).toBe('en');
      expect(response.body.data[1].locale).toBe(null);
      expect(response.body.data[2].locale).toBe('en');
      // Assert the document statuses
      expect(response.body.data[0].status).toBe(undefined);
      expect(response.body.data[1].status).toBe('modified');
      expect(response.body.data[2].status).toBe('draft');
      expect(response.body.data[3].status).toBe(undefined);
      // Dates must be ISO strings on the wire (not Date→{} after serialization)
      for (const doc of response.body.data) {
        expect(typeof doc.updatedAt).toBe('string');
        expect(doc.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(doc.updatedAt).not.toEqual({});
      }
    });

    /**
     * GET /content-manager/homepage/recent-documents?action=publish
     * - Used to display the list of recently published documents in a widget on the Homepage.
     */
    it('finds the most recently published documents', async () => {
      // Create draft and publish documents
      const article = await documents<Document>(ctx.server, articleUid, 'create', {
        data: {
          title: 'The Paperback Writer',
        },
      });
      const tag = await documents<Document>(ctx.server, tagUid, 'create', {
        data: {
          slug: 'Tag 1',
        },
      });
      // Create non draft and publish document
      const author = await documents<Document>(ctx.server, authorUid, 'create', {
        data: {
          name: 'Paul McCartney',
        },
      });

      // Publish the article
      await documents(ctx.server, articleUid, 'publish', {
        documentId: article.documentId,
      });
      // Update published document to create a 'modified' status
      await documents(ctx.server, articleUid, 'update', {
        documentId: article.documentId,
        data: {
          title: 'Paperback Writer',
        },
      });
      await documents(ctx.server, tagUid, 'publish', {
        documentId: tag.documentId,
      });
      // Update the author (won't be included in the response)
      await documents(ctx.server, authorUid, 'update', {
        documentId: author.documentId,
        data: {
          name: 'John Lennon',
        },
      });

      const response = await rq({
        method: 'GET',
        url: '/content-manager/homepage/recent-documents?action=publish',
      });

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toHaveLength(3);
      // `every` returns a boolean: the old `.not.toBe(null)` passed whatever the documents were
      expect(response.body.data.every((doc: RecentDocument) => doc.publishedAt)).toBe(true);
      expect(response.body.data[0].title).toBe('Tag 1');
      expect(response.body.data[0].status).toBe('published');
      // Assert the data is the published data, but the status should be modified
      expect(response.body.data[1].title).toBe('The Paperback Writer');
      expect(response.body.data[1].status).toBe('modified');
      for (const doc of response.body.data) {
        expect(typeof doc.updatedAt).toBe('string');
        expect(typeof doc.publishedAt).toBe('string');
        expect(doc.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(doc.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(doc.updatedAt).not.toEqual({});
        expect(doc.publishedAt).not.toEqual({});
      }
    });

    /**
     * GET /content-manager/homepage/recent-documents?action=publish
     * - Used to display the list of recently published documents (no matter the locale) in a widget on the Homepage.
     */
    it('finds published documents from different locales', async () => {
      // Create and publish an article in English locale (default)
      const englishArticle = await documents<Document>(ctx.server, articleUid, 'create', {
        data: {
          title: 'English Article Title',
        },
        locale: 'en',
      });
      await documents(ctx.server, articleUid, 'publish', {
        documentId: englishArticle.documentId,
        locale: 'en',
      });

      // Create and publish an article in French locale
      const frenchArticle = await documents<Document>(ctx.server, articleUid, 'create', {
        data: {
          title: 'Titre Article Français',
        },
        locale: 'fr',
      });
      await documents(ctx.server, articleUid, 'publish', {
        documentId: frenchArticle.documentId,
        locale: 'fr',
      });

      // Create and publish an article in German locale
      const germanArticle = await documents<Document>(ctx.server, articleUid, 'create', {
        data: {
          title: 'Deutscher Artikel Titel',
        },
        locale: 'de',
      });
      await documents(ctx.server, articleUid, 'publish', {
        documentId: germanArticle.documentId,
        locale: 'de',
      });

      const response = await rq({
        method: 'GET',
        url: '/content-manager/homepage/recent-documents?action=publish',
      });

      expect(response.statusCode).toBe(200);
      // We expect the 3 new documents, but also one that was published in the previous test
      expect(response.body.data).toHaveLength(4);
      // `every` returns a boolean: the old `.not.toBe(null)` passed whatever the documents were
      expect(response.body.data.every((doc: RecentDocument) => doc.publishedAt)).toBe(true);

      // Verify we have entries from different locales
      const locales = response.body.data.map((doc: RecentDocument) => doc.locale);
      expect(locales).toContain('en');
      expect(locales).toContain('fr');
      expect(locales).toContain('de');

      // Verify the titles are correct for each locale
      const titles = response.body.data.map((doc: RecentDocument) => doc.title);
      expect(titles).toContain('English Article Title');
      expect(titles).toContain('Titre Article Français');
      expect(titles).toContain('Deutscher Artikel Titel');

      // Verify all entries have published status
      expect(response.body.data.every((doc: RecentDocument) => doc.status === 'published')).toBe(
        true
      );
    });

    afterAll(async () => {
      // Clean up locales
      await queryDb(ctx.server, 'plugin::i18n.locale', 'deleteMany', {
        where: { code: { $ne: 'en' } },
      });
      await deleteDocuments();
    });
  });

  describe('Count Documents', () => {
    /**
     * GET /content-manager/homepage/count-documents
     * - Used to display a chart with the count of draft, modified and published documents in a widget on the Homepage.
     */
    it('returns the count of draft, modified and published documents', async () => {
      // Create draft, modified and published documents
      // Draft article
      await documents(ctx.server, articleUid, 'create', {
        data: {
          title: 'The Paperback Writer',
        },
      });

      // Modified tag
      const tagModified = await documents<Document>(ctx.server, tagUid, 'create', {
        data: {
          slug: 'Tag 1',
        },
      });
      await documents(ctx.server, tagUid, 'publish', {
        documentId: tagModified.documentId,
      });
      await documents(ctx.server, tagUid, 'update', {
        documentId: tagModified.documentId,
        data: {
          slug: 'Tag One',
        },
      });

      // Publish authors (draftAndPublish is false, so created documents are published by default)
      await documents(ctx.server, authorUid, 'create', {
        data: {
          name: 'Stephen King',
        },
      });
      await documents(ctx.server, authorUid, 'create', {
        data: {
          name: 'Michael Crichton',
        },
      });

      // Get the count of documents
      const response = await rq({
        method: 'GET',
        url: '/content-manager/homepage/count-documents',
      });

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toMatchObject({
        draft: 1,
        modified: 1,
        published: 2,
      });
    });

    it('counts more than one modified document per content type', async () => {
      const before = await rq({
        method: 'GET',
        url: '/content-manager/homepage/count-documents',
      });

      // Create 3 additional articles, publish them, then update the draft so
      // each one lands in the 'modified' bucket.
      const articleCount = 3;
      for (let i = 0; i < articleCount; i += 1) {
        const article = await documents<Document>(ctx.server, articleUid, 'create', {
          data: {
            title: `Modified Article ${i}`,
          },
        });
        await documents(ctx.server, articleUid, 'publish', {
          documentId: article.documentId,
        });
        await documents(ctx.server, articleUid, 'update', {
          documentId: article.documentId,
          data: { title: `Modified Article ${i} (updated)` },
        });
      }

      const after = await rq({
        method: 'GET',
        url: '/content-manager/homepage/count-documents',
      });

      expect(after.statusCode).toBe(200);
      // The buggy implementation would return modified ≤ 1 here.
      expect(after.body.data.modified - before.body.data.modified).toBe(articleCount);
    });

    afterAll(async () => {
      await deleteDocuments();
    });
  });

  /**
   * document_id-level bucket semantics for localized D&P content types.
   * Each test compares the counts before and after its change, so counts are not polluted by
   * other cases.
   */
  describe('Count Documents — document_id semantics (i18n)', () => {
    const getCountDocuments = () =>
      rq({
        method: 'GET',
        url: '/content-manager/homepage/count-documents',
      });

    beforeAll(async () => {
      await seed(ctx.server, { locales: [{ name: 'French', code: 'fr' }] });
    });

    it('counts a never-published multi-locale document once in draft', async () => {
      const before = await getCountDocuments();

      const en = await documents<Document>(ctx.server, articleUid, 'create', {
        data: { title: 'Never published EN' },
        locale: 'en',
      });
      await documents(ctx.server, articleUid, 'create', {
        data: { documentId: en.documentId, title: 'Never published FR' },
        locale: 'fr',
      });

      const rows = await queryDb<Array<{ publishedAt: string | null }>>(
        ctx.server,
        articleUid,
        'findMany',
        { where: { documentId: en.documentId } }
      );
      expect(rows.length).toBeGreaterThanOrEqual(2);
      expect(rows.every((row) => row.publishedAt === null)).toBe(true);

      const after = await getCountDocuments();

      expect(after.statusCode).toBe(200);
      expect(after.body.data.draft - before.body.data.draft).toBe(1);
      expect(after.body.data.published - before.body.data.published).toBe(0);
      expect(after.body.data.modified - before.body.data.modified).toBe(0);
    });

    it('places a partially localized published document in a single bucket (modified, not also published)', async () => {
      const before = await getCountDocuments();

      const en = await documents<Document>(ctx.server, articleUid, 'create', {
        data: { title: 'Partial i18n EN' },
        locale: 'en',
      });
      await documents(ctx.server, articleUid, 'publish', {
        documentId: en.documentId,
        locale: 'en',
      });
      await documents(ctx.server, articleUid, 'create', {
        data: { documentId: en.documentId, title: 'Partial i18n FR draft' },
        locale: 'fr',
      });

      const after = await getCountDocuments();

      expect(after.statusCode).toBe(200);
      // en is published in sync; fr exists only as draft → document_id is modified, not published.
      expect(after.body.data.modified - before.body.data.modified).toBe(1);
      expect(after.body.data.published - before.body.data.published).toBe(0);
      expect(after.body.data.draft - before.body.data.draft).toBe(0);
    });

    it('counts a fully published in-sync multi-locale document once in published', async () => {
      const before = await getCountDocuments();

      const en = await documents<Document>(ctx.server, articleUid, 'create', {
        data: { title: 'Full i18n EN' },
        locale: 'en',
      });
      await documents(ctx.server, articleUid, 'publish', {
        documentId: en.documentId,
        locale: 'en',
      });

      const fr = await documents<Document>(ctx.server, articleUid, 'create', {
        data: { documentId: en.documentId, title: 'Full i18n FR' },
        locale: 'fr',
      });
      await documents(ctx.server, articleUid, 'publish', {
        documentId: fr.documentId,
        locale: 'fr',
      });

      const after = await getCountDocuments();

      expect(after.statusCode).toBe(200);
      expect(after.body.data.published - before.body.data.published).toBe(1);
      expect(after.body.data.modified - before.body.data.modified).toBe(0);
      expect(after.body.data.draft - before.body.data.draft).toBe(0);
    });
  });
});
