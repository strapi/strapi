import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const PAGE_UID: UID.ContentType = 'api::page.page';
const ARTICLE_UID: UID.ContentType = 'api::article.article';
const NOTE_UID: UID.ContentType = 'api::note.note';
const HOME_UID: UID.ContentType = 'api::home.home';
const FILE_UID: UID.ContentType = 'plugin::upload.file';

interface ReadOptions {
  uid?: UID.ContentType;
  status?: 'draft' | 'published';
}

interface Page {
  id: Data.ID;
  documentId: Data.DocumentID;
  locale: string;
}

interface Block {
  id: Data.ID;
  heading: string | null;
  page?: Page | null;
  pages?: Page[];
  cover?: { id: Data.ID } | null;
}

interface Outer {
  id: Data.ID;
  name: string | null;
  inner: Block | null;
  inners: Block[];
}

interface Article {
  documentId: Data.DocumentID;
  shared: Block | null;
  outer: Outer | null;
  blocks: Block[];
  zone: Array<Block & Outer & { __component: string }>;
}

const localized = { i18n: { localized: true } };
const notLocalized = { i18n: { localized: false } };

const LOCALES = ['en', 'de', 'fr'];

/** What the admin sends for a relation nobody touched */
const untouched = { connect: [], disconnect: [] };

const connect = (...pages: Page[]) => ({
  connect: pages.map(({ documentId }) => ({ documentId })),
  disconnect: [],
});

const blockPopulate = { populate: ['page', 'pages', 'cover'] };
const outerPopulate = { populate: { inner: blockPopulate, inners: blockPopulate } };

const articlePopulate = {
  shared: blockPopulate,
  blocks: blockPopulate,
  outer: outerPopulate,
  zone: {
    on: {
      'shared.block': blockPopulate,
      'shared.teaser': { populate: ['page'] },
      'shared.outer': outerPopulate,
    },
  },
};

let ctx: TestApp;
let admin: Client;
let contentApi: Client;

const links = (block: Block | null | undefined) => ({
  page: block?.page ? `${block.page.documentId}@${block.page.locale}` : null,
  pages: (block?.pages ?? []).map((page) => `${page.documentId}@${page.locale}`),
});

const expectedLinks = (locale: string, page: Page | null, pages: Page[] = []) => ({
  page: page ? `${page.documentId}@${locale}` : null,
  pages: pages.map(({ documentId }) => `${documentId}@${locale}`),
});

describe('i18n - creating a locale with a non-localized component that holds relations', () => {
  const createPage = async (title: string, locales = LOCALES) => {
    const page = await documents<Page>(ctx.server, PAGE_UID, 'create', {
      locale: locales[0],
      data: { title },
    });

    for (const locale of locales.slice(1)) {
      await documents(ctx.server, PAGE_UID, 'update', {
        documentId: page.documentId,
        locale,
        data: { title: `${title} ${locale}` },
      });
    }

    await documents(ctx.server, PAGE_UID, 'publish', { documentId: page.documentId, locale: '*' });

    return page;
  };

  const createPages = async (...titles: string[]) => {
    const pages: Page[] = [];

    for (const title of titles) {
      pages.push(await createPage(title));
    }

    return pages;
  };

  const createArticle = async (data: Record<string, unknown>, uid = ARTICLE_UID) => {
    const article = await documents<Article>(ctx.server, uid, 'create', {
      locale: 'en',
      data: { title: 'English', ...data },
    });

    await documents(ctx.server, uid, 'update', {
      documentId: article.documentId,
      locale: 'de',
      data: { title: 'German' },
    });

    return article;
  };

  const readArticle = (
    documentId: Data.DocumentID,
    locale: string,
    { uid = ARTICLE_UID, status = 'draft' }: ReadOptions = {}
  ) =>
    documents<Article>(ctx.server, uid, 'findOne', {
      documentId,
      locale,
      status,
      populate: articlePopulate,
    });

  const expectInEveryLocale = async (
    documentId: Data.DocumentID,
    pick: (article: Article) => unknown,
    expected: (locale: string) => unknown,
    { locales = LOCALES, ...options }: ReadOptions & { locales?: string[] } = {}
  ) => {
    for (const locale of locales) {
      const article = await readArticle(documentId, locale, options);

      expect(pick(article), `${locale} ${options.status ?? 'draft'}`).toEqual(expected(locale));
    }
  };

  const expectSharedLinks = (
    documentId: Data.DocumentID,
    page: Page | null,
    pages: Page[] = [],
    options: Parameters<typeof expectInEveryLocale>[3] = {}
  ) =>
    expectInEveryLocale(
      documentId,
      ({ shared }) => links(shared),
      (locale) => expectedLinks(locale, page, pages),
      options
    );

  const saveFrench = (
    documentId: Data.DocumentID,
    data: Record<string, unknown>,
    uid = ARTICLE_UID
  ) =>
    admin.put(`/content-manager/collection-types/${uid}/${documentId}`, {
      query: { locale: 'fr' },
      body: { title: 'French', ...data },
    });

  /** What the edit view prefills a missing locale with, before it empties the relations */
  const getPrefilledForm = async (documentId: Data.DocumentID) => {
    const res = await admin.get(`/content-manager/collection-types/${ARTICLE_UID}/${documentId}`, {
      query: { locale: 'fr' },
    });

    expect(res.status).toBe(200);

    return res.body.meta.availableLocales[0] as Article;
  };

  const toFormBlock = <TBlock extends Block>(block: TBlock) => ({
    ...block,
    page: untouched,
    pages: untouched,
  });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-non-localized-component-relations-new-locale',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: 'shared.block',
          displayName: 'block',
          attributes: {
            heading: { type: 'string' },
            page: { type: 'relation', relation: 'oneToOne', target: PAGE_UID },
            pages: { type: 'relation', relation: 'oneToMany', target: PAGE_UID },
            cover: { type: 'media', multiple: false },
          },
        });
        scaffoldComponent(app, {
          uid: 'shared.teaser',
          displayName: 'teaser',
          attributes: {
            heading: { type: 'string' },
            page: { type: 'relation', relation: 'oneToOne', target: PAGE_UID },
          },
        });
        scaffoldComponent(app, {
          uid: 'shared.outer',
          displayName: 'outer',
          attributes: {
            name: { type: 'string' },
            inner: { type: 'component', component: 'shared.block', repeatable: false },
            inners: { type: 'component', component: 'shared.block', repeatable: true },
          },
        });
        scaffoldContentType(app, {
          singularName: 'page',
          displayName: 'Page',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: { title: { type: 'string', pluginOptions: localized } },
        });

        const attributes = {
          title: { type: 'string', pluginOptions: localized },
          shared: {
            type: 'component',
            component: 'shared.block',
            repeatable: false,
            pluginOptions: notLocalized,
          },
          outer: {
            type: 'component',
            component: 'shared.outer',
            repeatable: false,
            pluginOptions: notLocalized,
          },
          blocks: {
            type: 'component',
            component: 'shared.block',
            repeatable: true,
            pluginOptions: notLocalized,
          },
          zone: {
            type: 'dynamiczone',
            components: ['shared.block', 'shared.teaser', 'shared.outer'],
            pluginOptions: notLocalized,
          },
        };
        scaffoldContentType(app, {
          singularName: 'article',
          displayName: 'Article',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes,
        });
        scaffoldContentType(app, {
          singularName: 'note',
          displayName: 'Note',
          draftAndPublish: false,
          pluginOptions: localized,
          attributes,
        });
        scaffoldContentType(app, {
          kind: 'singleType',
          singularName: 'home',
          displayName: 'Home',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes,
        });
      },
      seed: {
        locales: [
          { name: 'French', code: 'fr' },
          { name: 'German', code: 'de' },
        ],
        adminUsers: [SUPER_ADMIN],
        apiTokens: [{ name: 'full', type: 'full-access' }],
      },
    });

    admin = await createAdminClient(ctx.server, SUPER_ADMIN);
    contentApi = createContentAPIClient(ctx.server, {
      token: ctx.seeded.apiTokens[0].accessKey,
    });
  });

  afterAll(stopAllServers);

  describe('Single component', () => {
    test('keeps relations sent without any change, and does not write the other locales', async () => {
      const [a, b, c] = await createPages('A', 'B', 'C');
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', page: a.documentId, pages: [b.documentId, c.documentId] },
      });
      const before = await readArticle(documentId, 'en');

      const res = await saveFrench(documentId, {
        shared: { heading: 'Shared', page: untouched, pages: untouched },
      });

      expect(res.status).toBe(200);
      await expectSharedLinks(documentId, a, [b, c]);
      expect((await readArticle(documentId, 'en')).shared?.id).toBe(before.shared?.id);
    });

    test('keeps relations and media left out of a draft sent to the Content API', async () => {
      const [a, b] = await createPages('A', 'B');
      const file = await queryDb<{ id: Data.ID }>(ctx.server, FILE_UID, 'create', {
        data: {
          name: 'a.png',
          hash: 'a',
          ext: '.png',
          mime: 'image/png',
          size: 1,
          url: '/a.png',
          provider: 'local',
        },
      });
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', page: a.documentId, pages: [b.documentId], cover: file.id },
      });

      const res = await contentApi.put(`/articles/${documentId}`, {
        query: { locale: 'fr', status: 'draft' },
        body: { data: { title: 'French', shared: { heading: 'Shared' } } },
      });

      expect(res.status).toBe(200);
      await expectInEveryLocale(
        documentId,
        ({ shared }) => ({ ...links(shared), cover: shared?.cover?.id }),
        (locale) => ({ ...expectedLinks(locale, a, [b]), cover: file.id })
      );
    });

    test('keeps the relation when another field of the component changes', async () => {
      const a = await createPage('A');
      const { documentId } = await createArticle({
        shared: { heading: 'Before', page: a.documentId },
      });

      const res = await saveFrench(documentId, {
        shared: { heading: 'After', page: untouched, pages: untouched },
      });

      expect(res.status).toBe(200);
      await expectInEveryLocale(
        documentId,
        ({ shared }) => ({ ...links(shared), heading: shared?.heading }),
        (locale) => ({ ...expectedLinks(locale, a), heading: 'After' })
      );
    });

    test('keeps the relation when the Document Service creates the default locale', async () => {
      const a = await createPage('A');
      const { documentId } = await documents<Article>(ctx.server, ARTICLE_UID, 'create', {
        locale: 'fr',
        data: { title: 'French', shared: { heading: 'Shared', page: a.documentId } },
      });

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId,
        locale: 'en',
        data: { title: 'English', shared: { heading: 'Shared', page: {} } },
      });

      await expectSharedLinks(documentId, a, [], { locales: ['en', 'fr'] });
    });

    test('applies connect and disconnect on top of the existing links', async () => {
      const [a, b, c, d] = await createPages('A', 'B', 'C', 'D');
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', page: a.documentId, pages: [a.documentId, b.documentId] },
      });
      const { shared: form } = await getPrefilledForm(documentId);

      const res = await saveFrench(documentId, {
        shared: {
          ...form,
          page: connect(b),
          pages: {
            connect: [
              { documentId: c.documentId, position: { before: b.documentId } },
              { documentId: d.documentId, position: { end: true } },
            ],
            disconnect: [{ documentId: a.documentId }],
          },
        },
      });

      expect(res.status).toBe(200);
      await expectSharedLinks(documentId, b, [c, b, d]);
    });

    test('keeps the other links when a component sent without an id disconnects one', async () => {
      const [a, b, c] = await createPages('A', 'B', 'C');
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', pages: [a.documentId, b.documentId] },
      });

      const res = await saveFrench(documentId, {
        shared: {
          heading: 'Shared',
          pages: { ...connect(c), disconnect: [{ documentId: a.documentId }] },
        },
      });

      expect(res.status).toBe(200);
      await expectSharedLinks(documentId, null, [b, c]);
    });

    test('applies a disconnect by the row id of a published page', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', pages: [a.documentId, b.documentId] },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId, locale: '*' });
      const published = await readArticle(documentId, 'en', { status: 'published' });

      const res = await contentApi.put(`/articles/${documentId}`, {
        query: { locale: 'fr', status: 'draft' },
        body: {
          data: {
            title: 'French',
            shared: {
              id: published.shared!.id,
              heading: 'Shared',
              pages: { disconnect: [{ id: published.shared!.pages![0].id }] },
            },
          },
        },
      });

      expect(res.status).toBe(200);
      await expectSharedLinks(documentId, null, [b]);
    });

    test('does not add the existing links to a component replaced by another one', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', page: a.documentId, pages: [a.documentId] },
      });

      // The admin sends the copy of another component without an id
      const res = await saveFrench(documentId, {
        shared: { heading: 'Copied', page: connect(b), pages: connect(b) },
      });

      expect(res.status).toBe(200);
      await expectSharedLinks(documentId, b, [b]);
    });

    test.each([
      { sent: 'null', page: null, pages: [] },
      { sent: 'an empty set', page: { set: [] }, pages: { set: [] } },
    ])('clears relations sent as $sent', async ({ page, pages }) => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', page: a.documentId, pages: [b.documentId] },
      });

      const res = await saveFrench(documentId, { shared: { heading: 'Shared', page, pages } });

      expect(res.status).toBe(200);
      await expectSharedLinks(documentId, null);
    });

    test('replaces relations sent as a full value', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', page: a.documentId, pages: [a.documentId] },
      });

      const res = await saveFrench(documentId, {
        shared: { heading: 'Shared', page: b.documentId, pages: { set: [b.documentId] } },
      });

      expect(res.status).toBe(200);
      await expectSharedLinks(documentId, b, [b]);
    });

    test('is rejected like an omitted component when a target has no entry in the new locale', async () => {
      const a = await createPage('Not in French', ['en', 'de']);
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', page: a.documentId },
      });

      const omitted = await saveFrench(documentId, {});
      const present = await saveFrench(documentId, {
        shared: { heading: 'Shared', page: untouched, pages: untouched },
      });

      expect(omitted.status).toBe(400);
      expect(present.status).toBe(400);
      expect(present.body.error.message).toBe(omitted.body.error.message);
      await expectSharedLinks(documentId, a, [], { locales: ['en', 'de'] });
    });

    test('keeps the relations of nested components', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        outer: {
          name: 'Outer',
          inner: { heading: 'Inner', page: a.documentId, pages: [b.documentId] },
          inners: [{ heading: 'Item', page: b.documentId }],
        },
      });
      const { outer: form } = await getPrefilledForm(documentId);

      const res = await saveFrench(documentId, {
        outer: { ...form, inner: toFormBlock(form!.inner!), inners: form!.inners.map(toFormBlock) },
      });

      expect(res.status).toBe(200);
      await expectInEveryLocale(
        documentId,
        ({ outer }) => [links(outer?.inner), outer?.inners.map(links)],
        (locale) => [expectedLinks(locale, a, [b]), [expectedLinks(locale, b)]]
      );
    });
  });

  describe('Repeatable component', () => {
    test('keeps the relations of the items sent without any change', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        blocks: [
          { heading: 'First', page: a.documentId, pages: [a.documentId, b.documentId] },
          { heading: 'Second', page: b.documentId },
        ],
      });
      const { blocks: form } = await getPrefilledForm(documentId);

      const res = await saveFrench(documentId, { blocks: form.map(toFormBlock) });

      expect(res.status).toBe(200);
      await expectInEveryLocale(
        documentId,
        ({ blocks }) => blocks.map(links),
        (locale) => [expectedLinks(locale, a, [a, b]), expectedLinks(locale, b)]
      );
    });

    test('follows the items when they are reordered, removed and added', async () => {
      const [a, b, c] = await createPages('A', 'B', 'C');
      const { documentId } = await createArticle({
        blocks: [
          { heading: 'First', page: a.documentId },
          { heading: 'Second', page: b.documentId },
          { heading: 'Third', page: c.documentId },
        ],
      });
      const { blocks: form } = await getPrefilledForm(documentId);
      const [first, , third] = form.map(toFormBlock);

      const res = await saveFrench(documentId, {
        blocks: [third, { heading: 'New', page: untouched, pages: untouched }, first],
      });

      expect(res.status).toBe(200);
      await expectInEveryLocale(
        documentId,
        ({ blocks }) => blocks.map(links),
        (locale) => [
          expectedLinks(locale, c),
          expectedLinks(locale, null),
          expectedLinks(locale, a),
        ]
      );
    });

    test('keeps the relations of items sent with the ids of another locale', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        blocks: [
          { heading: 'First', page: a.documentId },
          { heading: 'Second', page: b.documentId },
        ],
      });
      const { blocks: german } = await readArticle(documentId, 'de');

      const res = await saveFrench(documentId, {
        blocks: [toFormBlock(german[1]), toFormBlock(german[0])],
      });

      expect(res.status).toBe(200);
      await expectInEveryLocale(
        documentId,
        ({ blocks }) => blocks.map(links),
        (locale) => [expectedLinks(locale, b), expectedLinks(locale, a)]
      );
    });

    test('does not guess the relations of items sent without an id', async () => {
      const a = await createPage('A');
      const { documentId } = await createArticle({
        blocks: [{ heading: 'First', page: a.documentId }],
      });

      const res = await saveFrench(documentId, { blocks: [{ heading: 'Other', page: untouched }] });

      expect(res.status).toBe(200);
      expect((await readArticle(documentId, 'fr')).blocks.map(links)).toEqual([
        expectedLinks('fr', null),
      ]);
    });
  });

  describe('Dynamic zone', () => {
    test('keeps the relations of the items sent without any change, in a new order', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        zone: [
          { __component: 'shared.block', heading: 'Block', page: a.documentId },
          { __component: 'shared.teaser', heading: 'Teaser', page: b.documentId },
        ],
      });
      const { zone: form } = await getPrefilledForm(documentId);
      const [block, teaser] = form;

      const res = await saveFrench(documentId, {
        zone: [{ ...teaser, page: untouched }, toFormBlock(block)],
      });

      expect(res.status).toBe(200);
      await expectInEveryLocale(
        documentId,
        ({ zone }) => zone.map(links),
        (locale) => [expectedLinks(locale, b), expectedLinks(locale, a)]
      );
    });

    test('follows the items of a repeatable component nested in an item', async () => {
      const [a, b, c] = await createPages('A', 'B', 'C');
      const { documentId } = await createArticle({
        zone: [
          {
            __component: 'shared.outer',
            name: 'Outer',
            inners: [
              { heading: 'First', page: a.documentId, pages: [a.documentId] },
              { heading: 'Second', page: b.documentId, pages: [b.documentId] },
            ],
          },
        ],
      });
      const { zone: form } = await getPrefilledForm(documentId);
      const [first, second] = form[0].inners.map(toFormBlock);

      const res = await saveFrench(documentId, {
        zone: [{ ...form[0], inners: [{ ...second, pages: connect(c) }, first] }],
      });

      expect(res.status).toBe(200);
      await expectInEveryLocale(
        documentId,
        ({ zone }) => zone[0].inners.map(links),
        (locale) => [expectedLinks(locale, b, [b, c]), expectedLinks(locale, a, [a])]
      );
    });

    test('does not give an item the relation of another component with the same id', async () => {
      const a = await createPage('A');
      const { documentId } = await createArticle({
        zone: [{ __component: 'shared.block', heading: 'Block', page: a.documentId }],
      });
      const { zone: form } = await getPrefilledForm(documentId);

      const res = await saveFrench(documentId, {
        zone: [
          { __component: 'shared.teaser', id: form[0].id, heading: 'Teaser', page: untouched },
        ],
      });

      expect(res.status).toBe(200);
      expect((await readArticle(documentId, 'fr')).zone.map(links)).toEqual([
        expectedLinks('fr', null),
      ]);
    });
  });

  describe('Locale created and published in one call', () => {
    test('keeps the draft and published relations', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        shared: { heading: 'Shared', page: a.documentId, pages: [b.documentId] },
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId, locale: '*' });

      const res = await contentApi.put(`/articles/${documentId}`, {
        query: { locale: 'fr' },
        body: { data: { title: 'French', shared: { heading: 'Shared', page: untouched } } },
      });

      expect(res.status).toBe(200);

      for (const status of ['draft', 'published'] as const) {
        await expectSharedLinks(documentId, a, [b], { status });
      }
    });

    test('keeps the relations of list items sent with their published ids', async () => {
      const [a, b] = await createPages('A', 'B');
      const { documentId } = await createArticle({
        blocks: [{ heading: 'First', page: a.documentId, pages: [b.documentId] }],
      });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId, locale: '*' });

      const published = await contentApi.get(`/articles/${documentId}`, {
        query: { locale: 'en', populate: '*' },
      });
      const { blocks: sent } = published.body.data;
      expect(sent).toEqual([{ id: expect.any(Number), heading: 'First' }]);

      const created = await contentApi.put(`/articles/${documentId}`, {
        query: { locale: 'fr' },
        body: { data: { title: 'French', blocks: sent } },
      });
      // Publishes the French draft again, and syncs what changed to the other published locales
      const edited = await contentApi.put(`/articles/${documentId}`, {
        query: { locale: 'fr' },
        body: { data: { title: 'New title' } },
      });

      expect(created.status).toBe(200);
      expect(edited.status).toBe(200);

      for (const status of ['draft', 'published'] as const) {
        await expectInEveryLocale(
          documentId,
          ({ blocks }) => blocks.map(links),
          (locale) => [expectedLinks(locale, a, [b])],
          { status }
        );
      }
    });
  });

  describe('Type without draft and publish linked to a type with it', () => {
    test.each([
      {
        sent: 'without any change',
        toDelta: () => untouched,
        expected: ([a, b]: Page[]) => [a, b],
      },
      {
        sent: 'with a connect',
        toDelta: (_linked: Page[], added: Page) => connect(added),
        expected: ([a, b, c]: Page[]) => [a, b, c],
      },
      {
        sent: 'with a disconnect by row id',
        toDelta: ([first]: Page[]) => ({ connect: [], disconnect: [{ id: first.id }] }),
        expected: ([, b]: Page[]) => [b],
      },
    ])('keeps the draft and published links $sent', async ({ toDelta, expected }) => {
      const [a, b, c] = await createPages('A', 'B', 'C');
      const { documentId } = await createArticle(
        { shared: { heading: 'Shared', page: a.documentId, pages: [a.documentId, b.documentId] } },
        NOTE_UID
      );
      const { shared: form } = await readArticle(documentId, 'en', { uid: NOTE_UID });

      const res = await saveFrench(
        documentId,
        { shared: { ...form, page: untouched, pages: toDelta(form!.pages!, c) } },
        NOTE_UID
      );

      expect(res.status).toBe(200);

      // The status selects the draft or the published row of the target
      for (const status of ['draft', 'published'] as const) {
        await expectSharedLinks(documentId, a, expected([a, b, c]), { uid: NOTE_UID, status });
      }
    });
  });

  test('keeps the relations of a single type', async () => {
    const [a, b] = await createPages('A', 'B');
    const { documentId } = await createArticle(
      { shared: { heading: 'Shared', page: a.documentId, pages: [b.documentId] } },
      HOME_UID
    );

    const res = await admin.put(`/content-manager/single-types/${HOME_UID}`, {
      query: { locale: 'fr' },
      body: { title: 'French', shared: { heading: 'Shared', page: untouched, pages: untouched } },
    });

    expect(res.status).toBe(200);
    await expectSharedLinks(documentId, a, [b], { uid: HOME_UID });
  });
});
