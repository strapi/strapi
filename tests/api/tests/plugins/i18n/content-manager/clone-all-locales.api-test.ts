import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const ARTICLE: UID.ContentType = 'api::article.article';
const PAGE: UID.ContentType = 'api::page.page';
const WRITER: UID.ContentType = 'api::writer.writer';
const BOOK: UID.ContentType = 'api::book.book';
const NOTE: UID.ContentType = 'api::note.note';

const localized = { i18n: { localized: true } };

const RESTRICTED_EDITOR = {
  email: 'restricted-editor@test.io',
  password: 'Testing123!',
  firstname: 'Restricted',
  lastname: 'Editor',
  roles: ['clone-restricted-editor'],
};

const PARTIAL_READER = {
  email: 'partial-reader@test.io',
  password: 'Testing123!',
  firstname: 'Partial',
  lastname: 'Reader',
  roles: ['clone-partial-reader'],
};

const AUTHOR = {
  email: 'clone-author@test.io',
  password: 'Testing123!',
  firstname: 'Clone',
  lastname: 'Author',
  roles: ['clone-author'],
};

const LOCALE_FIELDS_EDITOR = {
  email: 'clone-locale-fields@test.io',
  password: 'Testing123!',
  firstname: 'Locale',
  lastname: 'Fields',
  roles: ['clone-en-all-fields', 'clone-fr-title-only'],
};

const OWN_FIELDS_READER = {
  email: 'clone-own-fields@test.io',
  password: 'Testing123!',
  firstname: 'Own',
  lastname: 'Fields',
  roles: ['clone-title-reader', 'clone-own-entries'],
};

type Row = {
  documentId: Data.DocumentID;
  locale: string;
  title: string;
  rating: number | null;
  publishedAt: string | null;
};

const allLocalesUrl = (uid: UID.ContentType, documentId: Data.DocumentID) =>
  `/content-manager/collection-types/${uid}/auto-clone/${documentId}/all-locales`;

describe('Content Manager: duplicate an entry in all its locales', () => {
  let ctx: TestApp;
  let rq: Client;
  let rqRestricted: Client;
  let rqPartialReader: Client;
  let rqAuthor: Client;
  let rqLocaleFields: Client;
  let rqOwnFields: Client;

  const createDocument = async (uid: UID.ContentType, dataByLocale: Record<string, object>) => {
    const [[firstLocale, firstData], ...otherLocales] = Object.entries(dataByLocale);
    const { documentId } = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      uid,
      'create',
      { locale: firstLocale, data: firstData }
    );

    for (const [locale, data] of otherLocales) {
      await documents(ctx.server, uid, 'update', { documentId, locale, data });
    }

    return documentId;
  };

  const findRows = (uid: UID.ContentType, documentId: Data.DocumentID) =>
    queryDb<Row[]>(ctx.server, uid, 'findMany', {
      where: { documentId },
      orderBy: [{ locale: 'asc' }, { publishedAt: 'desc' }],
    });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-cm-clone-all-locales',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'article',
          pluralName: 'articles',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            rating: { type: 'integer', pluginOptions: { i18n: { localized: false } } },
          },
        });
        scaffoldContentType(app, {
          singularName: 'page',
          pluralName: 'pages',
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            slug: { type: 'uid', targetField: 'title', pluginOptions: localized },
          },
        });
        scaffoldContentType(app, {
          singularName: 'writer',
          pluralName: 'writers',
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            books: { type: 'relation', relation: 'oneToMany', target: BOOK, mappedBy: 'writer' },
          },
        });
        scaffoldContentType(app, {
          singularName: 'book',
          pluralName: 'books',
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            writer: {
              type: 'relation',
              relation: 'manyToOne',
              target: WRITER,
              inversedBy: 'books',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'note',
          pluralName: 'notes',
          attributes: { title: { type: 'string' } },
        });
      },
      seed: {
        locales: [
          { code: 'fr', name: 'French (fr)' },
          { code: 'it', name: 'Italian (it)' },
        ],
        adminRoles: [
          {
            name: 'Clone restricted editor',
            code: 'clone-restricted-editor',
            permissions: [
              {
                action: 'plugin::content-manager.explorer.create',
                subject: ARTICLE,
                properties: { fields: ['title'], locales: ['en', 'fr'] },
                conditions: [],
              },
              {
                action: 'plugin::content-manager.explorer.read',
                subject: ARTICLE,
                properties: { fields: ['title', 'rating'], locales: ['en', 'fr', 'it'] },
                conditions: [],
              },
            ],
          },
          {
            name: 'Clone partial reader',
            code: 'clone-partial-reader',
            permissions: [
              {
                action: 'plugin::content-manager.explorer.create',
                subject: ARTICLE,
                properties: { fields: ['title'], locales: ['en', 'fr', 'it'] },
                conditions: [],
              },
              {
                action: 'plugin::content-manager.explorer.read',
                subject: ARTICLE,
                properties: { fields: ['title'], locales: ['en', 'fr'] },
                conditions: [],
              },
            ],
          },
          {
            name: 'Clone author',
            code: 'clone-author',
            permissions: ['create', 'read', 'update'].map((action) => ({
              action: `plugin::content-manager.explorer.${action}`,
              subject: ARTICLE,
              properties: { fields: ['title', 'rating'], locales: ['en', 'fr'] },
              conditions: ['admin::is-creator'],
            })),
          },
          {
            name: 'Clone en all fields',
            code: 'clone-en-all-fields',
            permissions: [
              {
                action: 'plugin::content-manager.explorer.create',
                subject: ARTICLE,
                properties: { fields: ['title', 'rating'], locales: ['en'] },
                conditions: [],
              },
              {
                action: 'plugin::content-manager.explorer.read',
                subject: ARTICLE,
                properties: { fields: ['title', 'rating'], locales: ['en', 'fr'] },
                conditions: [],
              },
            ],
          },
          {
            name: 'Clone fr title only',
            code: 'clone-fr-title-only',
            permissions: [
              {
                action: 'plugin::content-manager.explorer.create',
                subject: ARTICLE,
                properties: { fields: ['title'], locales: ['fr'] },
                conditions: [],
              },
            ],
          },
          {
            name: 'Clone title reader',
            code: 'clone-title-reader',
            permissions: [
              {
                action: 'plugin::content-manager.explorer.read',
                subject: ARTICLE,
                properties: { fields: ['title'], locales: ['en', 'fr'] },
                conditions: [],
              },
            ],
          },
          {
            name: 'Clone own entries',
            code: 'clone-own-entries',
            permissions: ['create', 'read'].map((action) => ({
              action: `plugin::content-manager.explorer.${action}`,
              subject: ARTICLE,
              properties: { fields: ['title', 'rating'], locales: ['en', 'fr'] },
              conditions: ['admin::is-creator'],
            })),
          },
        ],
        adminUsers: [
          SUPER_ADMIN,
          RESTRICTED_EDITOR,
          PARTIAL_READER,
          AUTHOR,
          LOCALE_FIELDS_EDITOR,
          OWN_FIELDS_READER,
        ],
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    rqRestricted = await createAdminClient(ctx.server, RESTRICTED_EDITOR);
    rqPartialReader = await createAdminClient(ctx.server, PARTIAL_READER);
    rqAuthor = await createAdminClient(ctx.server, AUTHOR);
    rqLocaleFields = await createAdminClient(ctx.server, LOCALE_FIELDS_EDITOR);
    rqOwnFields = await createAdminClient(ctx.server, OWN_FIELDS_READER);
  });

  afterAll(stopAllServers);

  test('duplicates every locale into one new document, as drafts', async () => {
    const sourceId = await createDocument(ARTICLE, {
      en: { title: 'Hello', rating: 4 },
      fr: { title: 'Bonjour' },
      it: { title: 'Ciao' },
    });
    await documents(ctx.server, ARTICLE, 'publish', { documentId: sourceId, locale: 'fr' });

    const res = await rq.post(allLocalesUrl(ARTICLE, sourceId), {
      query: { locale: 'fr' },
      body: {},
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ locale: 'fr', title: 'Bonjour' });
    expect(res.body.data.documentId).not.toBe(sourceId);
    expect([...res.body.meta.clonedLocales].sort()).toEqual(['en', 'fr', 'it']);
    expect(res.body.meta.skippedLocales).toEqual([]);

    const copies = await findRows(ARTICLE, res.body.data.documentId);
    expect(copies).toMatchObject([
      { locale: 'en', title: 'Hello', rating: 4, publishedAt: null },
      { locale: 'fr', title: 'Bonjour', rating: 4, publishedAt: null },
      { locale: 'it', title: 'Ciao', rating: 4, publishedAt: null },
    ]);

    // The source keeps its three drafts and its published French version
    expect(await findRows(ARTICLE, sourceId)).toHaveLength(4);
  });

  test('skips the locales the role cannot create, and empties the fields it cannot create', async () => {
    const sourceId = await createDocument(ARTICLE, {
      en: { title: 'Hello', rating: 4 },
      fr: { title: 'Bonjour' },
      it: { title: 'Ciao' },
    });

    const res = await rqRestricted.post(allLocalesUrl(ARTICLE, sourceId), {
      query: { locale: 'en' },
      body: {},
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ locale: 'en', title: 'Hello' });
    expect([...res.body.meta.clonedLocales].sort()).toEqual(['en', 'fr']);
    expect(res.body.meta.skippedLocales).toEqual(['it']);

    expect(await findRows(ARTICLE, res.body.data.documentId)).toMatchObject([
      { locale: 'en', title: 'Hello', rating: null },
      { locale: 'fr', title: 'Bonjour', rating: null },
    ]);
  });

  test('copies only the locales the role can read', async () => {
    const sourceId = await createDocument(ARTICLE, {
      en: { title: 'Hello' },
      fr: { title: 'Bonjour' },
      it: { title: 'Ciao' },
    });

    const res = await rqPartialReader.post(allLocalesUrl(ARTICLE, sourceId), {
      query: { locale: 'en' },
      body: {},
    });

    expect(res.status).toBe(200);
    expect([...res.body.meta.clonedLocales].sort()).toEqual(['en', 'fr']);
    expect(await findRows(ARTICLE, res.body.data.documentId)).toMatchObject([
      { locale: 'en', title: 'Hello' },
      { locale: 'fr', title: 'Bonjour' },
    ]);
  });

  test('empties a field the user cannot create in one of the copied locales', async () => {
    const sourceId = await createDocument(ARTICLE, {
      en: { title: 'Hello', rating: 4 },
      fr: { title: 'Bonjour' },
    });

    const res = await rqLocaleFields.post(allLocalesUrl(ARTICLE, sourceId), {
      query: { locale: 'en' },
      body: {},
    });

    expect(res.status).toBe(200);
    expect([...res.body.meta.clonedLocales].sort()).toEqual(['en', 'fr']);
    // One value is shared by every locale, and the user cannot create it in French
    expect(await findRows(ARTICLE, res.body.data.documentId)).toMatchObject([
      { locale: 'en', title: 'Hello', rating: null },
      { locale: 'fr', title: 'Bonjour', rating: null },
    ]);
  });

  test('empties a field the user cannot read on the source entry', async () => {
    const sourceId = await createDocument(ARTICLE, {
      en: { title: 'Hello', rating: 4 },
      fr: { title: 'Bonjour' },
    });

    const res = await rqOwnFields.post(allLocalesUrl(ARTICLE, sourceId), {
      query: { locale: 'en' },
      body: {},
    });

    expect(res.status).toBe(200);
    expect([...res.body.meta.clonedLocales].sort()).toEqual(['en', 'fr']);
    expect(await findRows(ARTICLE, res.body.data.documentId)).toMatchObject([
      { locale: 'en', title: 'Hello', rating: null },
      { locale: 'fr', title: 'Bonjour', rating: null },
    ]);
  });

  test('duplicates the entry of a role limited to what its users created', async () => {
    const created = await rqAuthor.post(`/content-manager/collection-types/${ARTICLE}`, {
      query: { locale: 'en' },
      body: { title: 'Mine' },
    });
    expect(created.status).toBe(201);
    const sourceId: Data.DocumentID = created.body.data.documentId;

    const translated = await rqAuthor.put(
      `/content-manager/collection-types/${ARTICLE}/${sourceId}`,
      {
        query: { locale: 'fr' },
        body: { title: 'La mienne' },
      }
    );
    expect(translated.status).toBe(200);

    const res = await rqAuthor.post(allLocalesUrl(ARTICLE, sourceId), {
      query: { locale: 'en' },
      body: {},
    });

    expect(res.status).toBe(200);
    expect([...res.body.meta.clonedLocales].sort()).toEqual(['en', 'fr']);
    expect(res.body.meta.skippedLocales).toEqual([]);
    expect(await findRows(ARTICLE, res.body.data.documentId)).toMatchObject([
      { locale: 'en', title: 'Mine', publishedAt: null },
      { locale: 'fr', title: 'La mienne', publishedAt: null },
    ]);
  });

  test('refuses a role that cannot create any locale of the entry', async () => {
    const sourceId = await createDocument(ARTICLE, { it: { title: 'Ciao' } });
    const articlesBefore = await queryDb<number>(ctx.server, ARTICLE, 'count');

    const res = await rqRestricted.post(allLocalesUrl(ARTICLE, sourceId), {
      query: { locale: 'it' },
      body: {},
    });

    expect(res.status).toBe(403);
    expect(await queryDb<number>(ctx.server, ARTICLE, 'count')).toBe(articlesBefore);
  });

  test.each([
    { uid: PAGE, field: 'slug', reason: 'unique' },
    { uid: WRITER, field: 'books', reason: 'relation' },
  ])(
    'refuses a content type with a field that blocks duplicating ($reason)',
    async ({ uid, field, reason }) => {
      const sourceId = await createDocument(uid, {
        en: { title: 'Hello' },
        fr: { title: 'Bonjour' },
      });
      const rowsBefore = await queryDb<number>(ctx.server, uid, 'count');

      const res = await rq.post(allLocalesUrl(uid, sourceId), {
        query: { locale: 'en' },
        body: {},
      });

      expect(res.status).toBe(400);
      expect(res.body.error.details.prohibitedFields).toEqual([[[field], reason]]);
      expect(await queryDb<number>(ctx.server, uid, 'count')).toBe(rowsBefore);
    }
  );

  test('refuses a content type that is not localized', async () => {
    const { documentId } = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      NOTE,
      'create',
      { data: { title: 'Note' } }
    );

    const res = await rq.post(allLocalesUrl(NOTE, documentId), { body: {} });

    expect(res.status).toBe(400);
  });

  test('answers 404 for a document that does not exist', async () => {
    const res = await rq.post(allLocalesUrl(ARTICLE, 'unknown-document-id'), {
      query: { locale: 'en' },
      body: {},
    });

    expect(res.status).toBe(404);
  });
});
