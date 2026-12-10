/**
 * A non-localized component is copied to the other locales of a document, and its relations are
 * resolved for each of them. A target with no entry in a locale must not empty the shared value.
 */
import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../../helpers';

const TAG_UID: UID.ContentType = 'api::tag.tag';
const ARTICLE_UID: UID.ContentType = 'api::article.article';

interface Tag {
  documentId: Data.DocumentID;
  locale: string;
  name: string;
}

interface Block {
  mode: string | null;
  tag?: Tag | null;
  tags?: Tag[];
}

interface Article {
  documentId: Data.DocumentID;
  rating: number | null;
  blocks: Block[];
  zone: Array<Block & { __component: string }>;
}

const localized = { i18n: { localized: true } };
const notLocalized = { i18n: { localized: false } };

let ctx: TestApp;

describe('i18n - non-localized components holding relations', () => {
  const createTag = async (name: string, locales: string[]) => {
    const tag = await documents<Tag>(ctx.server, TAG_UID, 'create', {
      locale: locales[0],
      data: { name },
    });

    for (const locale of locales.slice(1)) {
      await documents(ctx.server, TAG_UID, 'update', {
        documentId: tag.documentId,
        locale,
        data: { name: `${name} ${locale}` },
      });
    }

    return tag;
  };

  const createArticle = async () => {
    const article = await documents<Article>(ctx.server, ARTICLE_UID, 'create', {
      locale: 'en',
      data: { title: 'English' },
    });

    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId: article.documentId,
      locale: 'fr',
      data: { title: 'French' },
    });

    return article;
  };

  const readArticle = (documentId: Data.DocumentID, locale: string) =>
    documents<Article>(ctx.server, ARTICLE_UID, 'findOne', {
      documentId,
      locale,
      populate: {
        blocks: { populate: ['tag', 'tags'] },
        zone: { on: { 'shared.block': { populate: ['tag', 'tags'] } } },
      },
    });

  const updateEnglish = (documentId: Data.DocumentID, data: Record<string, unknown>) =>
    documents(ctx.server, ARTICLE_UID, 'update', { documentId, locale: 'en', data });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-non-localized-component-relations',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: 'shared.block',
          displayName: 'block',
          attributes: {
            mode: { type: 'string' },
            tag: { type: 'relation', relation: 'oneToOne', target: TAG_UID },
            tags: { type: 'relation', relation: 'oneToMany', target: TAG_UID },
          },
        });
        scaffoldContentType(app, {
          singularName: 'tag',
          displayName: 'Tag',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            name: { type: 'string', pluginOptions: localized },
          },
        });
        scaffoldContentType(app, {
          singularName: 'article',
          displayName: 'Article',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            rating: { type: 'integer', pluginOptions: notLocalized },
            blocks: {
              type: 'component',
              component: 'shared.block',
              repeatable: true,
              pluginOptions: notLocalized,
            },
            zone: {
              type: 'dynamiczone',
              components: ['shared.block'],
              pluginOptions: notLocalized,
            },
          },
        });
      },
      seed: { locales: [{ name: 'French', code: 'fr' }] },
    });
  });

  afterAll(stopAllServers);

  test('keeps the component on every locale when its relation has no entry in one of them', async () => {
    const tag = await createTag('English only', ['en']);
    const article = await createArticle();

    await updateEnglish(article.documentId, {
      rating: 5,
      blocks: [{ mode: 'a', tag: tag.documentId }],
    });

    const french = await readArticle(article.documentId, 'fr');

    // Written without its relation, the row would spread back on the next change to it from fr
    expect(french.blocks).toEqual([]);
    // The other shared fields still sync
    expect(french.rating).toBe(5);

    // Change another shared field from fr, sending the whole form as an admin save does
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId: article.documentId,
      locale: 'fr',
      data: { rating: 6, blocks: french.blocks },
    });

    const english = await readArticle(article.documentId, 'en');

    expect(english.rating).toBe(6);
    expect(english.blocks).toHaveLength(1);
    expect(english.blocks[0].tag?.documentId).toBe(tag.documentId);
  });

  test('keeps the component when only some targets of a relation exist in the locale', async () => {
    const shared = await createTag('Both locales', ['en', 'fr']);
    const englishOnly = await createTag('English only too', ['en']);
    const article = await createArticle();

    await updateEnglish(article.documentId, {
      blocks: [{ mode: 'a', tags: [shared.documentId, englishOnly.documentId] }],
    });

    expect((await readArticle(article.documentId, 'fr')).blocks).toEqual([]);

    const english = await readArticle(article.documentId, 'en');

    expect(english.blocks[0].tags).toHaveLength(2);
  });

  test('keeps a dynamic zone when one of its components loses a relation', async () => {
    const shared = await createTag('Both locales, zone', ['en', 'fr']);
    const englishOnly = await createTag('English only, zone', ['en']);
    const article = await createArticle();

    await updateEnglish(article.documentId, {
      zone: [
        { __component: 'shared.block', tag: shared.documentId },
        { __component: 'shared.block', tag: englishOnly.documentId },
      ],
    });

    expect((await readArticle(article.documentId, 'fr')).zone).toEqual([]);
    expect((await readArticle(article.documentId, 'en')).zone).toHaveLength(2);
  });

  test('keeps the published component when its relation has no published entry in a locale', async () => {
    const tag = await createTag('English only, published', ['en']);
    const article = await createArticle();

    await documents(ctx.server, TAG_UID, 'publish', { documentId: tag.documentId, locale: 'en' });
    await updateEnglish(article.documentId, { blocks: [{ mode: 'a', tag: tag.documentId }] });
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: article.documentId,
      locale: '*',
    });

    const readPublished = (locale: string) =>
      documents<Article>(ctx.server, ARTICLE_UID, 'findOne', {
        documentId: article.documentId,
        locale,
        status: 'published',
        populate: { blocks: { populate: ['tag'] } },
      });

    expect((await readPublished('fr')).blocks).toEqual([]);
    expect((await readPublished('en')).blocks[0].tag?.documentId).toBe(tag.documentId);
  });

  test('still syncs the component when its relations exist in the locale', async () => {
    const shared = await createTag('Both locales, synced', ['en', 'fr']);
    const article = await createArticle();

    await updateEnglish(article.documentId, {
      blocks: [{ mode: 'a', tag: shared.documentId }],
    });

    const french = await readArticle(article.documentId, 'fr');

    expect(french.blocks).toHaveLength(1);
    expect(french.blocks[0].mode).toBe('a');
    expect(french.blocks[0].tag).toMatchObject({ documentId: shared.documentId, locale: 'fr' });
  });
});
