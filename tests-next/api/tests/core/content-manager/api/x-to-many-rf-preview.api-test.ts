import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * The relations of an x-to-many field, page by page, as the edit view relation input and the list
 * view relation cell load them (`GET /content-manager/relations/:model/:documentId/:field`). The
 * failure cases of this route are in `find-relations.api-test.ts`.
 */

type Row = { id: Data.ID; documentId: Data.DocumentID };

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
      categories: category.slice(0, PRODUCT_CATEGORY_COUNT).map((entry) => entry.id),
      shops: shop.slice(0, PRODUCT_SHOP_COUNT).map((entry) => entry.id),
    },
  ],
};

const productUid: UID.ContentType = 'api::product.product';
const relationsUrl = (field: string) =>
  `/content-manager/relations/${productUid}/${data.product[0].documentId}/${field}`;

const toDocumentIds = (rows: Array<{ documentId: Data.DocumentID }>) =>
  rows.map((row) => row.documentId);

const createFixtures = async (uid: UID.ContentType, entries: Record<string, unknown>[]) => {
  const rows: Row[] = [];
  for (const entry of entries) {
    rows.push(await queryDb<Row>(ctx.server, uid, 'create', { data: entry }));
  }
  return rows;
};

describe('x-to-many relations of a document, page by page', () => {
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
    data.product = await createFixtures(productUid, fixtures.product(data));
  });

  afterAll(stopAllServers);

  describe('Default Behavior', () => {
    test('Returns the first page of the shops field', async () => {
      const { body, statusCode } = await rq.get(relationsUrl('shops'));

      expect(statusCode).toBe(200);
      expect(body.results).toHaveLength(10);
      expect(body.pagination).toMatchObject({ page: 1, pageSize: 10, pageCount: 2, total: 12 });
      expect(toDocumentIds(data.shop)).toEqual(expect.arrayContaining(toDocumentIds(body.results)));
    });

    test('Returns all the relations of the categories field', async () => {
      const { body, statusCode } = await rq.get(relationsUrl('categories'));

      expect(statusCode).toBe(200);
      expect(body.pagination).toMatchObject({ page: 1, pageSize: 10, pageCount: 1, total: 5 });
      expect(toDocumentIds(body.results).sort()).toEqual(
        toDocumentIds(data.category.slice(0, PRODUCT_CATEGORY_COUNT)).sort()
      );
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
      const { body, statusCode } = await rq.get(relationsUrl('shops'), {
        qs: { page, pageSize },
      });

      expect(statusCode).toBe(200);

      const { pagination, results } = body;

      expect(pagination).toMatchObject({ page, pageSize, total: PRODUCT_SHOP_COUNT });
      expect(results).toHaveLength(Math.min(pageSize, PRODUCT_SHOP_COUNT - pageSize * (page - 1)));
    });

    test('The pages together hold every relation once', async () => {
      const pages = await Promise.all(
        [1, 2, 3].map((page) => rq.get(relationsUrl('shops'), { qs: { page, pageSize: 5 } }))
      );

      const documentIds = pages.flatMap(({ body }) => toDocumentIds(body.results));
      expect(documentIds.sort()).toEqual(toDocumentIds(data.shop).sort());
    });
  });
});
