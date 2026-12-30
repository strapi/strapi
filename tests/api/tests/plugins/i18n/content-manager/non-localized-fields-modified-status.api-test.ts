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
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const LABEL_UID: UID.ContentType = 'api::label.label';
const COMMENT_UID: UID.ContentType = 'api::comment.comment';
const POST_UID: UID.ContentType = 'api::post.post';
const FILE_UID: UID.ContentType = 'plugin::upload.file';
const BLOCK_UID: UID.Component = 'shared.block';

type Status = 'draft' | 'modified' | 'published';
type Values = Record<string, unknown>;

interface Entry {
  id: Data.ID;
  documentId: Data.DocumentID;
  updatedAt: string;
  rating: number | null;
}

const localized = { i18n: { localized: true } };
const notLocalized = { i18n: { localized: false } };

let ctx: TestApp;
let admin: Client;

const articleUrl = (documentId: Data.DocumentID) =>
  `/content-manager/collection-types/${ARTICLE_UID}/${documentId}`;

const save = async (documentId: Data.DocumentID, locale: string, values: Values) => {
  const res = await admin.put(articleUrl(documentId), { query: { locale }, body: values });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};

const publish = async (documentId: Data.DocumentID, locale: string, values: Values = {}) => {
  const res = await admin.post(`${articleUrl(documentId)}/actions/publish`, {
    query: { locale },
    body: values,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};

const statusOf = async (documentId: Data.DocumentID, locale: string): Promise<Status> => {
  const res = await admin.get(articleUrl(documentId), { query: { locale } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.status;
};

const findRow = (documentId: Data.DocumentID, locale: string, status: 'draft' | 'published') =>
  queryDb<Entry>(ctx.server, ARTICLE_UID, 'findOne', {
    where: {
      documentId,
      locale,
      publishedAt: status === 'published' ? { $notNull: true } : { $null: true },
    },
  });

const createFile = (name: string) =>
  queryDb<{ id: Data.ID }>(ctx.server, FILE_UID, 'create', {
    data: {
      name: `${name}.png`,
      hash: `${name}_hash`,
      ext: '.png',
      mime: 'image/png',
      size: 1,
      provider: 'local',
      url: `/uploads/${name}.png`,
      folderPath: '/',
    },
  });

const createTag = async (name: string, publishedLocales: string[]) => {
  const { documentId } = await documents<Entry>(ctx.server, TAG_UID, 'create', {
    locale: 'en',
    data: { name },
  });
  await documents(ctx.server, TAG_UID, 'update', { documentId, locale: 'fr', data: { name } });
  for (const locale of publishedLocales) {
    await documents(ctx.server, TAG_UID, 'publish', { documentId, locale });
  }
  return documentId;
};

const createPublishedArticle = async (locales = ['en', 'fr'], english: Values = {}) => {
  const { documentId } = await documents<Entry>(ctx.server, ARTICLE_UID, 'create', {
    locale: 'en',
    data: { title: 'en', rating: 1, ...english },
  });
  for (const locale of locales.filter((code) => code !== 'en')) {
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId,
      locale,
      data: { title: locale },
    });
  }
  for (const locale of locales) {
    await publish(documentId, locale);
    expect(await statusOf(documentId, locale)).toBe('published');
  }
  return documentId;
};

const waysToPublishFrench: Array<
  [string, (documentId: Data.DocumentID, values: Values) => Promise<void>]
> = [
  ['the Content Manager publish action', (documentId, values) => publish(documentId, 'fr', values)],
  [
    'a draft save, then a publish',
    async (documentId, values) => {
      await save(documentId, 'fr', values);
      await save(documentId, 'fr', { title: 'fr, saved again' });
      await publish(documentId, 'fr');
    },
  ],
  [
    'an update with the published status',
    async (documentId, values) => {
      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId,
        locale: 'fr',
        status: 'published',
        data: values,
      });
    },
  ],
];

describe('i18n - status of the other locales when a shared field is published', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-non-localized-fields-modified-status',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: BLOCK_UID,
          displayName: 'block',
          attributes: {
            text: { type: 'string' },
            secret: { type: 'password' },
            image: { type: 'media', multiple: false },
            tag: { type: 'relation', relation: 'oneToOne', target: TAG_UID },
          },
        });
        scaffoldContentType(app, {
          singularName: 'tag',
          displayName: 'Tag',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: { name: { type: 'string', pluginOptions: localized } },
        });
        scaffoldContentType(app, {
          singularName: 'label',
          displayName: 'Label',
          draftAndPublish: false,
          attributes: {
            name: { type: 'string' },
            articles: {
              type: 'relation',
              relation: 'manyToMany',
              target: ARTICLE_UID,
              inversedBy: 'labels',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'comment',
          displayName: 'Comment',
          draftAndPublish: false,
          attributes: {
            text: { type: 'string' },
            related: { type: 'relation', relation: 'morphToOne' },
          },
        });
        scaffoldContentType(app, {
          singularName: 'post',
          displayName: 'Post',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            rating: { type: 'integer', pluginOptions: notLocalized },
            comments: {
              type: 'relation',
              relation: 'morphMany',
              target: COMMENT_UID,
              morphBy: 'related',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'article',
          displayName: 'Article',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            slug: { type: 'uid', targetField: 'title' },
            secret: { type: 'password', pluginOptions: localized },
            price: { type: 'decimal', pluginOptions: localized },
            day: { type: 'date', pluginOptions: localized },
            hour: { type: 'time', pluginOptions: localized },
            moment: { type: 'datetime', pluginOptions: localized },
            settings: { type: 'json', pluginOptions: localized },
            cover: { type: 'media', multiple: false, pluginOptions: localized },
            gallery: { type: 'media', multiple: true, pluginOptions: localized },
            tag: { type: 'relation', relation: 'oneToOne', target: TAG_UID },
            tags: { type: 'relation', relation: 'oneToMany', target: TAG_UID },
            labels: {
              type: 'relation',
              relation: 'manyToMany',
              target: LABEL_UID,
              mappedBy: 'articles',
            },
            related: { type: 'relation', relation: 'oneToMany', target: ARTICLE_UID },
            block: { type: 'component', component: BLOCK_UID, pluginOptions: localized },
            blocks: {
              type: 'component',
              component: BLOCK_UID,
              repeatable: true,
              pluginOptions: localized,
            },
            zone: { type: 'dynamiczone', components: [BLOCK_UID], pluginOptions: localized },
            rating: { type: 'integer', pluginOptions: notLocalized },
            sharedSecret: { type: 'password', pluginOptions: notLocalized },
            sharedCover: { type: 'media', multiple: false, pluginOptions: notLocalized },
            sharedBlocks: {
              type: 'component',
              component: BLOCK_UID,
              repeatable: true,
              pluginOptions: notLocalized,
            },
          },
        });
      },
      seed: {
        locales: [
          { name: 'French', code: 'fr' },
          { name: 'German', code: 'de' },
        ],
        adminUsers: [SUPER_ADMIN],
      },
    });
    admin = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  test.each(waysToPublishFrench)(
    'with %s, a locale with unpublished edits stays modified and the others end published',
    async (_name, publishFrench) => {
      const documentId = await createPublishedArticle(['en', 'fr', 'de']);
      await save(documentId, 'en', { title: 'en, edited' });
      expect(await statusOf(documentId, 'en')).toBe('modified');

      await publishFrench(documentId, { rating: 2 });

      expect((await findRow(documentId, 'en', 'published')).rating).toBe(2);
      expect((await findRow(documentId, 'de', 'published')).rating).toBe(2);
      expect(await statusOf(documentId, 'en')).toBe('modified');
      expect(await statusOf(documentId, 'de')).toBe('published');
      expect(await statusOf(documentId, 'fr')).toBe('published');

      await publish(documentId, 'en');

      expect(await statusOf(documentId, 'en')).toBe('published');
    }
  );

  test('the list view and the locale picker show the same status', async () => {
    const documentId = await createPublishedArticle(['en', 'fr', 'de']);
    await save(documentId, 'en', { title: 'en, edited' });

    await publish(documentId, 'fr', { rating: 2 });

    const list = await admin.get(`/content-manager/collection-types/${ARTICLE_UID}`, {
      query: { locale: 'en', filters: { documentId: { $eq: documentId } } },
    });
    expect(list.body.results).toMatchObject([{ documentId, status: 'modified' }]);

    const french = await admin.get(articleUrl(documentId), { query: { locale: 'fr' } });
    const statuses = french.body.meta.availableLocales.map(
      ({ locale, status }: { locale: string; status: Status }) => [locale, status]
    );
    expect(Object.fromEntries(statuses)).toEqual({ en: 'modified', de: 'published' });
  });

  test('publishing several locales at once leaves the edits of another one modified', async () => {
    const documentId = await createPublishedArticle(['en', 'fr', 'de']);
    await save(documentId, 'en', { title: 'en, edited' });
    await save(documentId, 'fr', { rating: 2 });

    await documents(ctx.server, ARTICLE_UID, 'publish', { documentId, locale: ['fr', 'de'] });

    expect(await statusOf(documentId, 'en')).toBe('modified');
    expect(await statusOf(documentId, 'fr')).toBe('published');
    expect(await statusOf(documentId, 'de')).toBe('published');
  });

  test('the published row of the other locale gets a new update date', async () => {
    const documentId = await createPublishedArticle();
    await save(documentId, 'en', { title: 'en, edited' });
    const before = await findRow(documentId, 'en', 'published');

    await publish(documentId, 'fr', { rating: 2 });

    const after = await findRow(documentId, 'en', 'published');
    expect(Date.parse(after.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
  });

  test('saving a shared field without publishing leaves the other locale modified', async () => {
    const documentId = await createPublishedArticle();

    await save(documentId, 'fr', { rating: 2 });

    expect(await statusOf(documentId, 'en')).toBe('modified');
    expect((await findRow(documentId, 'en', 'draft')).rating).toBe(2);
    expect((await findRow(documentId, 'en', 'published')).rating).toBe(1);
  });

  describe('when the only unpublished edit is', () => {
    let first: Data.DocumentID;
    let second: Data.DocumentID;

    beforeAll(async () => {
      first = await createTag('first', ['en', 'fr']);
      second = await createTag('second', ['en', 'fr']);
    });

    const edits: Array<[string, () => Promise<{ published: Values; edited: Values }>]> = [
      [
        'a relation',
        async () => ({ published: { tag: first }, edited: { tag: { set: [second] } } }),
      ],
      [
        'the order of a relation',
        async () => ({
          published: { tags: [first, second] },
          edited: { tags: { set: [second, first] } },
        }),
      ],
      [
        'a media field',
        async () => ({
          published: { cover: (await createFile('published')).id },
          edited: { cover: (await createFile('edited')).id },
        }),
      ],
      [
        'a localized component',
        async () => ({
          published: { block: { text: 'published' } },
          edited: { block: { text: 'edited' } },
        }),
      ],
      [
        'a relation in a localized component',
        async () => ({
          published: { block: { text: 'same', tag: first } },
          edited: { block: { text: 'same', tag: { set: [second] } } },
        }),
      ],
      [
        'a localized dynamic zone',
        async () => ({
          published: { zone: [{ __component: BLOCK_UID, text: 'published' }] },
          edited: {
            zone: [
              { __component: BLOCK_UID, text: 'published' },
              { __component: BLOCK_UID, text: 'added' },
            ],
          },
        }),
      ],
    ];

    test.each(edits)('%s, the locale stays modified', async (_name, getValues) => {
      const { published, edited } = await getValues();
      const documentId = await createPublishedArticle(['en', 'fr'], published);
      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId,
        locale: 'en',
        data: edited,
      });
      expect(await statusOf(documentId, 'en')).toBe('modified');

      await publish(documentId, 'fr', { rating: 2 });

      expect(await statusOf(documentId, 'en')).toBe('modified');
    });
  });

  test('a locale without edits ends published whatever its fields hold', async () => {
    const tag = await createTag('published', ['en', 'fr']);
    const draftTag = await createTag('never published', []);
    const labels: Data.DocumentID[] = [];
    for (const name of ['first', 'second']) {
      const label = await documents<Entry>(ctx.server, LABEL_UID, 'create', { data: { name } });
      labels.unshift(label.documentId);
    }
    const related = await createPublishedArticle();
    const [a, b] = [await createFile('a'), await createFile('b')];
    const block = { text: 'text', secret: 'secret', image: a.id, tag };

    const documentId = await createPublishedArticle(['en', 'fr'], {
      slug: 'slug',
      secret: 'secret',
      price: 12.5,
      day: '2026-01-02',
      hour: '10:20:30.000',
      moment: '2026-01-02T10:20:30.000Z',
      settings: { b: [1, { c: null }], a: true },
      cover: a.id,
      gallery: [b.id, a.id],
      tag: draftTag,
      tags: [tag, draftTag],
      labels,
      related: [related],
      block,
      blocks: [block, { ...block, tag: draftTag }],
      zone: [{ __component: BLOCK_UID, ...block }],
      sharedSecret: 'secret',
      sharedCover: b.id,
      sharedBlocks: [block],
    });

    await publish(documentId, 'fr', { rating: 2 });

    expect((await findRow(documentId, 'en', 'published')).rating).toBe(2);
    expect(await statusOf(documentId, 'en')).toBe('published');
  });

  test('a morphMany link, which publishing leaves on the draft, is not an unpublished edit', async () => {
    const { documentId: comment } = await documents<Entry>(ctx.server, COMMENT_UID, 'create', {
      data: { text: 'comment' },
    });
    const { documentId } = await documents<Entry>(ctx.server, POST_UID, 'create', {
      locale: 'en',
      data: { title: 'en', rating: 1, comments: [comment] },
    });
    await documents(ctx.server, POST_UID, 'update', {
      documentId,
      locale: 'fr',
      data: { title: 'fr' },
    });
    await documents(ctx.server, POST_UID, 'publish', { documentId, locale: '*' });

    const url = `/content-manager/collection-types/${POST_UID}/${documentId}`;
    const published = await admin.post(`${url}/actions/publish`, {
      query: { locale: 'fr' },
      body: { rating: 2 },
    });
    expect(published.status, JSON.stringify(published.body)).toBe(200);

    const { comments } = await queryDb<{ comments: unknown[] }>(ctx.server, POST_UID, 'findOne', {
      where: { documentId, locale: 'en', publishedAt: { $null: true } },
      populate: { comments: true },
    });
    expect(comments).toHaveLength(1);
    const english = await admin.get(url, { query: { locale: 'en' } });
    expect(english.body.data.status).toBe('published');
  });

  test('a locale stays modified when its edit of a shared field was not synced', async () => {
    const { documentId: englishOnlyTag } = await documents<Entry>(ctx.server, TAG_UID, 'create', {
      locale: 'en',
      status: 'published',
      data: { name: 'English only' },
    });
    const documentId = await createPublishedArticle();
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId,
      locale: 'en',
      data: { sharedBlocks: [{ text: 'edited', tag: englishOnlyTag }] },
    });
    expect(await statusOf(documentId, 'en')).toBe('modified');

    await publish(documentId, 'fr', { rating: 2 });

    expect(await statusOf(documentId, 'en')).toBe('modified');
  });

  test('a locale stays modified when a shared field reaches its draft only', async () => {
    const tagPublishedInFrench = await createTag('published in French only', ['fr']);
    const documentId = await createPublishedArticle();

    await publish(documentId, 'fr', {
      sharedBlocks: [{ text: 'new', tag: tagPublishedInFrench }],
    });

    const readBlocks = (status: 'draft' | 'published') =>
      documents<{ sharedBlocks: unknown[] }>(ctx.server, ARTICLE_UID, 'findOne', {
        documentId,
        locale: 'en',
        status,
        populate: ['sharedBlocks'],
      });
    expect((await readBlocks('draft')).sharedBlocks).toHaveLength(1);
    expect((await readBlocks('published')).sharedBlocks).toHaveLength(0);
    expect(await statusOf(documentId, 'en')).toBe('modified');
  });

  test('a locale that was never published stays a draft', async () => {
    const documentId = await createPublishedArticle(['en', 'fr']);
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId,
      locale: 'de',
      data: { title: 'de' },
    });

    await publish(documentId, 'fr', { rating: 2 });

    expect(await findRow(documentId, 'de', 'published')).toBeNull();
    expect((await findRow(documentId, 'de', 'draft')).rating).toBe(2);
    expect(await statusOf(documentId, 'de')).toBe('draft');
  });
});
