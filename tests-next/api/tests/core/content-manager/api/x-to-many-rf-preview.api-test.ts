import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

type Row = { id: Data.ID; documentId: Data.DocumentID };

const difference = <T>(array: T[], values: T[]) => array.filter((item) => !values.includes(item));
const toIds = (arr: Array<{ id: Data.ID }>) => [...new Set(arr.map((item) => item.id))];

let ctx: TestApp;
let rq: Rq;

const data: { product: Row[]; category: Row[]; shop: Row[] } = {
  product: [],
  category: [],
  shop: [],
};

const productModel = {
  attributes: {
    name: {
      type: 'string',
      unique: true,
    },
    categories: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::category.category',
      mappedBy: 'product',
    },
    shops: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::shop.shop',
    },
  },
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
};

const categoryModel = {
  attributes: {
    name: {
      type: 'string',
      unique: true,
    },
    product: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::product.product',
      inversedBy: 'categories',
    },
  },
  displayName: 'Category',
  singularName: 'category',
  pluralName: 'categories',
};

const shopModel = {
  attributes: {
    name: {
      type: 'string',
      unique: true,
    },
    metadata: {
      type: 'string',
    },
  },
  displayName: 'Shop',
  singularName: 'shop',
  pluralName: 'shops',
};

const PRODUCT_SHOP_COUNT = 12;
const PRODUCT_CATEGORY_COUNT = 5;
const fixtures = {
  shop: [
    { name: 'SH.A', metadata: 'foobar' },
    { name: 'SH.B', metadata: 'foobar' },
    { name: 'SH.C', metadata: 'foobar' },
    { name: 'SH.D', metadata: 'foobar' },
    { name: 'SH.E', metadata: 'foobar' },
    { name: 'SH.F', metadata: 'foobar' },
    { name: 'SH.G', metadata: 'foobar' },
    { name: 'SH.H', metadata: 'foobar' },
    { name: 'SH.I', metadata: 'foobar' },
    { name: 'SH.J', metadata: 'foobar' },
    { name: 'SH.K', metadata: 'foobar' },
    { name: 'SH.L', metadata: 'foobar' },
  ],
  category: [
    { name: 'CT.A' },
    { name: 'CT.B' },
    { name: 'CT.C' },
    { name: 'CT.D' },
    { name: 'CT.E' },
    { name: 'CT.F' },
    { name: 'CT.G' },
    { name: 'CT.H' },
    { name: 'CT.I' },
    { name: 'CT.J' },
    { name: 'CT.K' },
    { name: 'CT.L' },
  ],
  product: ({ shop, category }: { shop: Row[]; category: Row[] }) => [
    {
      name: 'PD.A',
      categories: category.slice(0, PRODUCT_CATEGORY_COUNT).map((entry) => entry?.id),
      shops: shop.slice(0, PRODUCT_SHOP_COUNT).map((entry) => entry?.id),
    },
  ],
};

const getUID = (modelName: string) => `api::${modelName}.${modelName}`;
const getCMPrefixUrl = (modelName: string) => `/content-manager/relations/${getUID(modelName)}`;

const createFixtures = async (uid: UID.ContentType, entries: Record<string, unknown>[]) => {
  const rows: Row[] = [];
  for (const entry of entries) {
    rows.push(await queryDb<Row>(ctx.server, uid, 'create', { data: entry }));
  }
  return rows;
};

// TODO: Fix relations
describe.skip('x-to-many RF Preview', () => {
  const cmProductUrl = getCMPrefixUrl(productModel.singularName);

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-x-to-many-rf-preview',
      scaffold(app) {
        scaffoldContentType(app, shopModel);
        scaffoldContentType(app, categoryModel);
        scaffoldContentType(app, productModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    data.shop = await createFixtures('api::shop.shop', fixtures.shop);
    data.category = await createFixtures('api::category.category', fixtures.category);
    data.product = await createFixtures('api::product.product', fixtures.product(data));
  });

  afterAll(stopAllServers);

  describe('Entity Misc', () => {
    test.each(['foobar', 'name'])(`Throws if the targeted field is invalid (%s)`, async (field) => {
      const product = data.product[0];
      const { body, statusCode } = await rq.get(`${cmProductUrl}/${product.id}/${field}`);

      expect(statusCode).toBe(400);
      expect(body).toMatchObject({
        data: null,
        error: {
          status: 400,
          name: 'BadRequestError',
          message: "This relational field doesn't exist",
          details: {},
        },
      });
    });

    test('Throws if the entity does not exist', async () => {
      const { body, statusCode } = await rq.get(`${cmProductUrl}/${data.shop[11].id}/categories`);

      expect(statusCode).toBe(404);
      expect(body).toMatchObject({
        data: null,
        error: {
          status: 404,
          name: 'NotFoundError',
          message: 'Not Found',
          details: {},
        },
      });
    });
  });

  describe('Default Behavior', () => {
    test('Should return a preview for the shops field', async () => {
      const product = data.product[0];

      const { body, statusCode } = await rq.get(`${cmProductUrl}/${product.id}/shops`);
      expect(statusCode).toBe(200);
      expect(body.results).toHaveLength(10);
      expect(body.pagination).toMatchObject({ page: 1, pageSize: 10, pageCount: 2, total: 12 });
      expect(difference(toIds(body.results), toIds(data.shop))).toHaveLength(0);
    });

    test('Should return a preview for the categories field', async () => {
      const product = data.product[0];

      const { body, statusCode } = await rq.get(`${cmProductUrl}/${product.id}/categories`);

      expect(statusCode).toBe(200);
      expect(body.results).toHaveLength(5);
      expect(body.pagination).toMatchObject({ page: 1, pageSize: 10, pageCount: 1, total: 5 });
      expect(difference(toIds(body.results), toIds(data.category))).toHaveLength(0);
    });
  });

  describe('Pagination', () => {
    test.each([
      [1, 10],
      [2, 10],
      [5, 1],
      [4, 2],
      [1, 100],
    ])('Custom pagination (%s, %s)', async (page, pageSize) => {
      const product = data.product[0];

      const { body, statusCode } = await rq.get(
        `${cmProductUrl}/${product.id}/shops?page=${page}&pageSize=${pageSize}`
      );

      expect(statusCode).toBe(200);

      const { pagination, results } = body;

      expect(pagination.page).toBe(page);
      expect(pagination.pageSize).toBe(pageSize);
      expect(results).toHaveLength(Math.min(pageSize, PRODUCT_SHOP_COUNT - pageSize * (page - 1)));
    });
  });
});
