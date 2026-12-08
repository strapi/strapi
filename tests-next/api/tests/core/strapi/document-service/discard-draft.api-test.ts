import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../helpers';

const NOTE_UID: UID.ContentType = 'api::discard-note.discard-note';
const PAGE_UID: UID.ContentType = 'api::discard-page.discard-page';

type Row = { id: Data.ID; locale: string | null; publishedAt: string | null; title: string };
type Document = { documentId: Data.DocumentID };
type DiscardResult = { documentId: Data.DocumentID; entries: Row[] };

const NO_PUBLISHED_VERSION = 'the document has no published version to restore';

describe('Document Service discardDraft', () => {
  let ctx: TestApp;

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

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-discard-draft',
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
      seed: { locales: [{ code: 'fr', name: 'French (fr)' }] },
    });
  });

  afterAll(stopAllServers);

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
