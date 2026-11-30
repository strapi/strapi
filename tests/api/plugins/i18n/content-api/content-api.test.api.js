'use strict';

const { createStrapiInstance } = require('api-tests/strapi');
const { createContentAPIRequest, transformToRESTResource } = require('api-tests/request');
const { createTestBuilder } = require('api-tests/builder');

let strapi;
let rq;

const categoryModel = {
  kind: 'collectionType',
  collectionName: 'categories',
  displayName: 'Category',
  singularName: 'category',
  pluralName: 'categories',
  description: '',
  name: 'Category',
  options: {},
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

const homepageModel = {
  kind: 'singleType',
  collectionName: 'homepages',
  displayName: 'Homepage',
  singularName: 'homepage',
  pluralName: 'homepages',
  options: {},
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    title: {
      type: 'string',
      required: true,
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
  },
};

const homepages = [
  {
    document: 'a',
    title: 'homepage title',
    locale: 'en',
  },
  {
    document: 'a',
    title: '홈페이지 제목',
    locale: 'ko',
  },
];

const categories = [
  {
    documentId: 'a',
    name: 'post',
    locale: 'en',
  },
  {
    documentId: 'a',
    name: '게시물',
    locale: 'ko',
  },
];

const data = {};

describe('i18n - Content API', () => {
  const builder = createTestBuilder();

  beforeAll(async () => {
    await builder
      .addContentTypes([homepageModel, categoryModel])
      .addFixtures('plugin::i18n.locale', [
        {
          name: 'Ko',
          code: 'ko',
        },
      ])
      .addFixtures(homepageModel.singularName, homepages)
      .addFixtures(categoryModel.singularName, categories)
      .build();

    strapi = await createStrapiInstance();
    rq = await createContentAPIRequest({ strapi });

    data.homepages = await builder.sanitizedFixturesFor(homepageModel.singularName, strapi);
    data.categories = await builder.sanitizedFixturesFor(categoryModel.singularName, strapi);
  });

  afterAll(async () => {
    // Delete all locales that have been created
    await strapi.db.query('plugin::i18n.locale').deleteMany({ where: { code: { $ne: 'en' } } });

    await strapi.destroy();
    await builder.cleanup();
  });

  describe('Test collection type', () => {
    test('Filter using the default locale when no parameter is specified', async () => {
      const res = await rq({
        method: 'GET',
        url: '/categories',
      });

      const { statusCode, body } = res;

      expect(statusCode).toBe(200);
      expect(Array.isArray(body.data)).toBe(true);
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject(transformToRESTResource(data.categories[0]));
    });

    test('Can filter on any locale', async () => {
      const res = await rq({
        method: 'GET',
        url: '/categories?locale=ko',
      });

      const { statusCode, body } = res;

      expect(statusCode).toBe(200);
      expect(Array.isArray(body.data)).toBe(true);
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject(transformToRESTResource(data.categories[1]));
    });
  });

  describe('Test single type', () => {
    test('Filter using the default locale when no parameter is specified', async () => {
      const res = await rq({
        method: 'GET',
        url: '/homepage',
      });

      const { statusCode, body } = res;

      expect(statusCode).toBe(200);
      expect(body.data).toMatchObject(transformToRESTResource(data.homepages[0]));
    });

    test('Can filter on any locale', async () => {
      const res = await rq({
        method: 'GET',
        url: '/homepage?locale=ko',
      });

      const { statusCode, body } = res;

      expect(statusCode).toBe(200);
      expect(body.data).toMatchObject(transformToRESTResource(data.homepages[1]));
    });
  });

  describe('Test locale validation on writes', () => {
    test('Cannot create an entry in a locale that does not exist', async () => {
      const res = await rq({
        method: 'POST',
        url: '/categories?locale=123',
        body: { data: { name: 'unknown locale' } },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: "This locale doesn't exist",
      });

      const count = await strapi.db
        .query('api::category.category')
        .count({ where: { locale: '123' } });
      expect(count).toBe(0);
    });

    test('Cannot update a single type in a locale that does not exist', async () => {
      const res = await rq({
        method: 'PUT',
        url: '/homepage?locale=123',
        body: { data: { title: 'unknown locale' } },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({ name: 'ValidationError' });
    });

    test('Can create an entry in an existing locale', async () => {
      const res = await rq({
        method: 'POST',
        url: '/categories?locale=ko',
        body: { data: { name: '새 게시물' } },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({ name: '새 게시물', locale: 'ko' });
    });
  });
});
