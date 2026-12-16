// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createTestInTransaction } from '../utils/db-reset';
import articleQueryResources from './resources/article-query';
import {
  ARTICLE_UID,
  createDbHelpers,
  setupDocumentServiceApp,
  type DocumentServiceApp,
} from './utils';

const NOTE_UID: UID.ContentType = 'api::discard-note.discard-note';
const PAGE_UID: UID.ContentType = 'api::discard-page.discard-page';

type Row = { id: Data.ID; locale: string | null; publishedAt: string | null; title: string };
type Document = { documentId: Data.DocumentID };
type DiscardResult = { documentId: Data.DocumentID; entries: Row[] };

const NO_PUBLISHED_VERSION = 'the document has no published version to restore';

let ctx: DocumentServiceApp;
const testInTransaction = createTestInTransaction(() => ctx.server);
const { findArticleDb, findArticlesDb } = createDbHelpers(() => ctx.server);

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-discard-draft',
    resources: {
      ...articleQueryResources,
      locales: [...articleQueryResources.locales, { code: 'fr', name: 'French (fr)' }],
    },
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'discard-note',
        draftAndPublish: true,
        attributes: { title: { type: 'string' } },
      });
      scaffoldContentType(app, {
        singularName: 'discard-page',
        draftAndPublish: true,
        pluginOptions: { i18n: { localized: true } },
        attributes: {
          title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
        },
      });
    },
  });
});

afterAll(stopAllServers);

describe('Document Service discardDraft', () => {
  const rowsOf = async (uid: UID.ContentType, documentId: Data.DocumentID) => {
    const rows = await queryDb<Row[]>(ctx.server, uid, 'findMany', {
      where: { documentId },
      select: ['id', 'locale', 'publishedAt', 'title'],
    });

    // Sorted here: databases do not sort null publishedAt values the same way
    return rows
      .map((row) => ({ ...row, publishedAt: row.publishedAt === null ? null : 'set' }))
      .sort((a, b) => {
        const byLocale = String(a.locale).localeCompare(String(b.locale));
        if (byLocale !== 0) {
          return byLocale;
        }

        return Number(a.publishedAt !== null) - Number(b.publishedAt !== null);
      });
  };

  const discardDraft = (uid: UID.ContentType, params: Record<string, unknown>) =>
    documents<DiscardResult>(ctx.server, uid, 'discardDraft', params);

  describe('a document without i18n', () => {
    test('rejects a draft-only document and keeps its draft', async () => {
      const { documentId } = await documents<Document>(ctx.server, NOTE_UID, 'create', {
        data: { title: 'Draft only' },
      });
      const rowsBefore = await rowsOf(NOTE_UID, documentId);

      await expect(discardDraft(NOTE_UID, { documentId })).rejects.toMatchObject({
        name: 'ValidationError',
        message: expect.stringContaining(NO_PUBLISHED_VERSION),
      });

      expect(rowsBefore).toEqual([
        expect.objectContaining({ title: 'Draft only', publishedAt: null }),
      ]);
      expect(await rowsOf(NOTE_UID, documentId)).toEqual(rowsBefore);
    });

    test('rebuilds the draft of a published document from its published version', async () => {
      const { documentId } = await documents<Document>(ctx.server, NOTE_UID, 'create', {
        data: { title: 'Published' },
        status: 'published',
      });
      await documents(ctx.server, NOTE_UID, 'update', {
        documentId,
        data: { title: 'Edited draft' },
      });

      const result = await discardDraft(NOTE_UID, { documentId });

      expect(result.entries).toEqual([
        expect.objectContaining({ title: 'Published', publishedAt: null }),
      ]);
      expect(await rowsOf(NOTE_UID, documentId)).toEqual([
        expect.objectContaining({ title: 'Published', publishedAt: null }),
        expect.objectContaining({ title: 'Published', publishedAt: 'set' }),
      ]);
    });

    test('returns no entries when no version matches', async () => {
      const documentId: Data.DocumentID = 'unknowndocument0000000000';

      await expect(discardDraft(NOTE_UID, { documentId })).resolves.toEqual({
        documentId,
        entries: [],
      });
      expect(await rowsOf(NOTE_UID, documentId)).toEqual([]);
    });
  });

  describe('a localized document', () => {
    // en: published, with an edited draft. fr: draft only.
    const createMixedDocument = async () => {
      const { documentId } = await documents<Document>(ctx.server, PAGE_UID, 'create', {
        data: { title: 'en published' },
        locale: 'en',
        status: 'published',
      });
      await documents(ctx.server, PAGE_UID, 'update', {
        documentId,
        locale: 'en',
        data: { title: 'en edited draft' },
      });
      await documents(ctx.server, PAGE_UID, 'update', {
        documentId,
        locale: 'fr',
        data: { title: 'fr draft only' },
      });

      return documentId;
    };

    test.each([
      ['every locale', '*'],
      ['a list of locales', ['en', 'fr']],
    ])(
      'for %s, rebuilds the published locales and keeps the draft-only ones',
      async (_label, locale) => {
        const documentId = await createMixedDocument();
        const [, , frDraft] = await rowsOf(PAGE_UID, documentId);

        const result = await discardDraft(PAGE_UID, { documentId, locale });

        expect(result.entries).toEqual([
          expect.objectContaining({ locale: 'en', title: 'en published', publishedAt: null }),
        ]);
        expect(await rowsOf(PAGE_UID, documentId)).toEqual([
          expect.objectContaining({ locale: 'en', title: 'en published', publishedAt: null }),
          expect.objectContaining({ locale: 'en', title: 'en published', publishedAt: 'set' }),
          frDraft,
        ]);
        expect(frDraft).toMatchObject({ locale: 'fr', title: 'fr draft only', publishedAt: null });
      }
    );

    test('rejects a draft-only locale and keeps every version', async () => {
      const documentId = await createMixedDocument();
      const rowsBefore = await rowsOf(PAGE_UID, documentId);

      await expect(discardDraft(PAGE_UID, { documentId, locale: 'fr' })).rejects.toMatchObject({
        name: 'ValidationError',
        message: expect.stringContaining(`${NO_PUBLISHED_VERSION} in fr`),
        details: { locales: ['fr'] },
      });

      expect(await rowsOf(PAGE_UID, documentId)).toEqual(rowsBefore);
    });

    test('rejects every locale of a document that has no published locale', async () => {
      const { documentId } = await documents<Document>(ctx.server, PAGE_UID, 'create', {
        data: { title: 'en draft only' },
        locale: 'en',
      });
      await documents(ctx.server, PAGE_UID, 'update', {
        documentId,
        locale: 'fr',
        data: { title: 'fr draft only' },
      });
      const rowsBefore = await rowsOf(PAGE_UID, documentId);

      await expect(discardDraft(PAGE_UID, { documentId, locale: '*' })).rejects.toMatchObject({
        name: 'ValidationError',
        message: expect.stringContaining(`${NO_PUBLISHED_VERSION} in en, fr`),
        details: { locales: ['en', 'fr'] },
      });

      expect(rowsBefore).toHaveLength(2);
      expect(await rowsOf(PAGE_UID, documentId)).toEqual(rowsBefore);
    });
  });
});

describe('Document Service', () => {
  describe('Discard Draft', () => {
    let documentId: Data.DocumentID;

    beforeAll(async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;
      documentId = articleDb.documentId;

      // Publish every draft in every locale
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId, locale: '*' });

      // Update drafts
      await Promise.all(
        ['es', 'nl', 'en'].map((locale) =>
          documents(ctx.server, ARTICLE_UID, 'update', {
            documentId,
            locale,
            data: {
              title: 'Draft Article',
            },
          })
        )
      );
    });

    testInTransaction('Discard all locale drafts of a document', async () => {
      // Discard drafts
      const result = await documents<DiscardResult>(ctx.server, ARTICLE_UID, 'discardDraft', {
        documentId,
        locale: '*',
      });

      const draftArticlesDb = await findArticlesDb({
        documentId,
        publishedAt: { $null: true },
      });

      // All published locales should have been discarded
      expect(result.entries.length).toBe(3);
      result.entries.forEach((version) => {
        expect(version.locale).not.toBe('es');
        expect(version.publishedAt).toBeNull();
        // The draft title should have been discarded
        expect(version.title).not.toBe('Draft Article');
      });

      // The 'es' locale was never published: its draft has nothing to be restored from and stays
      expect(draftArticlesDb.length).toBe(4);
      draftArticlesDb.forEach((article) => {
        expect(article.publishedAt).toBeNull();
        if (article.locale === 'es') {
          expect(article.title).toBe('Draft Article');
        } else {
          // The draft title should have been discarded
          expect(article.title).not.toBe('Draft Article');
        }
      });
    });

    testInTransaction('Discard a single locale of a document', async () => {
      // Discard english draft
      const result = await documents<DiscardResult>(ctx.server, ARTICLE_UID, 'discardDraft', {
        documentId,
        locale: 'en',
      });

      const draftArticlesDb = await findArticlesDb({
        documentId,
        publishedAt: { $null: true },
      });

      // Only english locale should have been discarded
      expect(result.entries.length).toBe(1);
      result.entries.forEach((version) => {
        expect(version.locale).toBe('en');
        expect(version.publishedAt).toBeNull();
        // The draft title should have been discarded
        expect(version.title).not.toBe('Draft Article');
      });

      // Rest of locales should not have been discarded
      expect(draftArticlesDb.length).toBeGreaterThanOrEqual(3);
      draftArticlesDb.forEach((article) => {
        // The draft title should not have been discarded
        if (['es', 'nl'].includes(article.locale)) {
          expect(article.title).toBe('Draft Article');
        }
      });
    });

    testInTransaction('Discard multiple locales of a document', async () => {
      // Discard 'en' and 'nl' drafts
      const localesToDiscard = ['en', 'nl'];
      const result = await documents<DiscardResult>(ctx.server, ARTICLE_UID, 'discardDraft', {
        documentId,
        locale: localesToDiscard,
      });

      const draftArticlesDb = await findArticlesDb({
        documentId,
        publishedAt: { $null: true },
      });

      // 'en' and 'nl' drafts should have been discarded
      expect(result.entries.length).toBe(2);
      result.entries.forEach((version) => {
        expect(localesToDiscard).toContain(version.locale);
        expect(version.publishedAt).toBeNull();
        // The draft title should have been discarded
        expect(version.title).not.toBe('Draft Article');
      });

      // Rest of locales should not have been discarded
      expect(draftArticlesDb.length).toBeGreaterThanOrEqual(3);
      draftArticlesDb.forEach((article) => {
        // The draft title should not have been discarded
        if (['es'].includes(article.locale)) {
          expect(article.title).toBe('Draft Article');
        }
      });
    });

    describe.each([
      ['null', null],
      ['an empty string', ''],
    ])('documentId is %s', (_label, documentId) => {
      testInTransaction(
        'rejects instead of matching legacy rows without a documentId',
        async () => {
          // Simulate rows left behind by the bug that persisted an empty document_id
          const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;
          await queryDb(ctx.server, ARTICLE_UID, 'updateMany', {
            where: { documentId: articleDb.documentId },
            data: { documentId },
          });
          const legacyRows = await findArticlesDb({ documentId });

          await expect(
            documents(ctx.server, ARTICLE_UID, 'discardDraft', { documentId, locale: '*' })
          ).rejects.toThrow('Cannot discard the draft of a document without a documentId');

          // Legacy rows are left untouched
          expect(await findArticlesDb({ documentId })).toEqual(legacyRows);
        }
      );
    });
  });
});
