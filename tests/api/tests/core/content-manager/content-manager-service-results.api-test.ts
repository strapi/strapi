/**
 * Runtime evidence for Content Manager service results that come straight from `strapi.db.query`
 * and are typed `any` by inference: `document-manager.findLocales` and
 * `document-metadata.getManyAvailableStatus`. Each test records the key set and value types of
 * the rows, for a localized and a non-localized content type. Later typing work relies on these
 * shapes: the hand-written contracts in `packages/core/content-manager/server/src/types/services.ts`
 * must follow them.
 *
 * The services run in the server, which also reads the shapes
 * (server/content-manager-service-results.js).
 */
import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

const articleUid: UID.ContentType = 'api::article.article';
const tagUid: UID.ContentType = 'api::tag.tag';

const localized = { i18n: { localized: true } };

const tagModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'tag',
  pluralName: 'tags',
  displayName: 'Tag',
  draftAndPublish: true,
  attributes: {
    name: { type: 'string' },
  },
};

const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  draftAndPublish: true,
  pluginOptions: localized,
  attributes: {
    title: { type: 'string', pluginOptions: localized },
    tag: { type: 'relation', relation: 'manyToOne', target: tagUid },
  },
};

const VERSION_ROW_SHAPE = {
  id: 'number',
  documentId: 'string',
  createdAt: 'string',
  updatedAt: 'string',
};

/** A row, the runtime type of each of its values, and of the values of each object it holds. */
interface ShapedRow {
  row: Record<string, unknown>;
  shape: Record<string, string>;
  nested: Record<string, Record<string, string>>;
}

const SCRIPT = 'content-manager-service-results';

describe('Content Manager service results (database rows)', () => {
  let ctx: TestApp;

  let articleDocumentId: Data.DocumentID;
  let tagDocumentId: Data.DocumentID;

  const getManyAvailableStatus = (params: {
    uid: UID.ContentType;
    documents?: unknown[];
    findLocales?: { id: Data.DocumentID; opts: Record<string, unknown> };
  }) => runInServer<ShapedRow[]>(ctx.server, SCRIPT, 'getManyAvailableStatus', params);

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-service-results',
      scaffold(app) {
        scaffoldContentType(app, tagModel);
        scaffoldContentType(app, articleModel);
        scaffoldServerScript(app, path.join(__dirname, `server/${SCRIPT}.js`));
      },
      seed: {
        locales: [{ code: 'fr', name: 'French' }],
      },
    });

    const tag = await documents<{ documentId: Data.DocumentID }>(ctx.server, tagUid, 'create', {
      data: { name: 'Tag' },
    });
    tagDocumentId = tag.documentId;
    await documents(ctx.server, tagUid, 'publish', { documentId: tagDocumentId });

    // `en` has a draft and a published version, `fr` only a draft
    const article = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      articleUid,
      'create',
      { data: { title: 'Article EN', tag: tagDocumentId }, locale: 'en' }
    );
    articleDocumentId = article.documentId;
    await documents(ctx.server, articleUid, 'update', {
      documentId: articleDocumentId,
      data: { title: 'Article FR', tag: tagDocumentId },
      locale: 'fr',
    });
    await documents(ctx.server, articleUid, 'publish', {
      documentId: articleDocumentId,
      locale: 'en',
    });
  });

  afterAll(stopAllServers);

  describe('document-manager.findLocales', () => {
    const ARTICLE_ROW_SHAPE = { ...VERSION_ROW_SHAPE, title: 'string', locale: 'string' };
    const TAG_ROW_SHAPE = { ...VERSION_ROW_SHAPE, name: 'string', locale: 'null' };

    const findLocales = (
      id: Data.DocumentID | Data.DocumentID[] | undefined,
      uid: UID.ContentType,
      opts: Record<string, unknown>
    ) => runInServer<ShapedRow[]>(ctx.server, SCRIPT, 'findLocales', { id, uid, opts });

    test('without isPublished, returns every version as a row without relations or status', async () => {
      const rows = await findLocales(articleDocumentId, articleUid, { locale: '*' });

      expect(rows).toHaveLength(3);
      expect(rows.map(({ row }) => [row.locale, row.publishedAt === null])).toEqual(
        expect.arrayContaining([
          ['en', true],
          ['en', false],
          ['fr', true],
        ])
      );

      const drafts = rows.filter(({ row }) => row.publishedAt === null);
      const published = rows.filter(({ row }) => row.publishedAt !== null);
      drafts.forEach(({ shape }) =>
        expect(shape).toEqual({ ...ARTICLE_ROW_SHAPE, publishedAt: 'null' })
      );
      published.forEach(({ shape }) =>
        expect(shape).toEqual({ ...ARTICLE_ROW_SHAPE, publishedAt: 'string' })
      );
    });

    test('with isPublished true, returns only published rows', async () => {
      const rows = await findLocales(articleDocumentId, articleUid, {
        locale: '*',
        isPublished: true,
      });

      expect(rows).toHaveLength(1);
      expect(rows[0].row.locale).toBe('en');
      expect(rows[0].shape).toEqual({ ...ARTICLE_ROW_SHAPE, publishedAt: 'string' });
    });

    test('with isPublished false, returns only draft rows', async () => {
      const rows = await findLocales(articleDocumentId, articleUid, {
        locale: ['en', 'fr'],
        isPublished: false,
      });

      expect(rows.map(({ row }) => row.locale).sort()).toEqual(['en', 'fr']);
      rows.forEach(({ shape }) =>
        expect(shape).toEqual({ ...ARTICLE_ROW_SHAPE, publishedAt: 'null' })
      );
    });

    test('with a single locale, filters on it', async () => {
      const rows = await findLocales(articleDocumentId, articleUid, { locale: 'fr' });

      expect(rows).toHaveLength(1);
      expect(rows[0].row.locale).toBe('fr');
    });

    test('with populate, adds the populated relation as a database row', async () => {
      const rows = await findLocales(articleDocumentId, articleUid, {
        locale: 'en',
        isPublished: false,
        populate: { tag: true },
      });

      expect(rows).toHaveLength(1);
      expect(rows[0].shape).toEqual({
        ...ARTICLE_ROW_SHAPE,
        publishedAt: 'null',
        tag: 'object',
      });
      // The draft points at the draft tag
      expect(rows[0].nested.tag).toEqual({
        ...TAG_ROW_SHAPE,
        publishedAt: 'null',
      });
    });

    test('on a non-localized content type, rows hold a null locale', async () => {
      const rows = await findLocales(tagDocumentId, tagUid, {});

      expect(rows).toHaveLength(2);
      const drafts = rows.filter(({ row }) => row.publishedAt === null);
      const published = rows.filter(({ row }) => row.publishedAt !== null);
      expect(drafts).toHaveLength(1);
      expect(published).toHaveLength(1);
      expect(drafts[0].shape).toEqual({ ...TAG_ROW_SHAPE, publishedAt: 'null' });
      expect(published[0].shape).toEqual({ ...TAG_ROW_SHAPE, publishedAt: 'string' });
    });
  });

  describe('document-metadata.getManyAvailableStatus', () => {
    // Only the selected scalar fields: no other attribute, no relation, no status
    const STATUS_ROW_KEYS = ['createdAt', 'documentId', 'id', 'locale', 'publishedAt', 'updatedAt'];

    test('returns no row for an empty batch', async () => {
      expect(await getManyAvailableStatus({ uid: articleUid, documents: [] })).toEqual([]);
    });

    test('for localized drafts, returns the published versions of their locales', async () => {
      const rows = await getManyAvailableStatus({
        uid: articleUid,
        findLocales: { id: articleDocumentId, opts: { locale: '*', isPublished: false } },
      });

      // `fr` has no published version
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0].shape).sort()).toEqual(STATUS_ROW_KEYS);
      expect(rows[0].shape).toEqual({
        ...VERSION_ROW_SHAPE,
        locale: 'string',
        publishedAt: 'string',
      });
      expect(rows[0].row.locale).toBe('en');
    });

    test('for a published version, returns its draft', async () => {
      const rows = await getManyAvailableStatus({
        uid: articleUid,
        findLocales: { id: articleDocumentId, opts: { locale: 'en', isPublished: true } },
      });

      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0].shape).sort()).toEqual(STATUS_ROW_KEYS);
      expect(rows[0].shape).toEqual({
        ...VERSION_ROW_SHAPE,
        locale: 'string',
        publishedAt: 'null',
      });
    });

    test('on a non-localized content type, rows hold a null locale', async () => {
      const rows = await getManyAvailableStatus({
        uid: tagUid,
        findLocales: { id: tagDocumentId, opts: { isPublished: false } },
      });

      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0].shape).sort()).toEqual(STATUS_ROW_KEYS);
      expect(rows[0].shape).toEqual({
        ...VERSION_ROW_SHAPE,
        locale: 'null',
        publishedAt: 'string',
      });
    });
  });
});
