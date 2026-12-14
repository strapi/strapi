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

const PRODUCT_UID: UID.ContentType = 'api::product.product';
const SHOP_UID: UID.ContentType = 'api::shop.shop';

const localized = { i18n: { localized: true } };

interface Product {
  id: Data.ID;
  documentId: Data.DocumentID;
  name: string;
  locale: string;
  publishedAt: string | null;
  updatedAt: string;
}

// The fields the relations endpoint returns for a product
const relationFields = ({ id, name, publishedAt, documentId, locale, updatedAt }: Product) => ({
  id,
  name,
  publishedAt,
  documentId,
  locale,
  updatedAt,
});

let ctx: TestApp;
let rq: Client;
const data: { products: Product[] } = {
  products: [],
};

const shops = [
  {
    name: 'market',
    locale: 'en',
  },
  {
    name: 'mercato',
    locale: 'it',
  },
];

// Linked by id: between localized types, the Document Service resolves a documentId in the
// entry's own locale, and the Italian product points to the English shop.
const products = ({ shop }: { shop: Array<{ id: Data.ID }> }) => {
  const shops = [shop[0].id];

  const entries = [
    {
      name: 'pomodoro',
      shops,
      locale: 'it',
    },
    {
      name: 'apple',
      shops,
      locale: 'en',
    },
  ];

  return entries;
};

describe('i18n - Find available relations', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-find-available-relations',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'product',
          displayName: 'Product',
          pluginOptions: localized,
          attributes: {
            name: { type: 'string' },
            shops: {
              type: 'relation',
              relation: 'manyToMany',
              target: SHOP_UID,
              mappedBy: 'products',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'shop',
          displayName: 'Shop',
          pluginOptions: localized,
          attributes: {
            name: { type: 'string' },
            products: {
              type: 'relation',
              relation: 'manyToMany',
              target: PRODUCT_UID,
              inversedBy: 'shops',
            },
          },
        });
      },
      seed: {
        locales: [{ name: 'It', code: 'it' }],
        adminUsers: [SUPER_ADMIN],
        entries: shops.map(({ locale, ...shop }) => ({ uid: SHOP_UID, data: shop, locale })),
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);

    const shopEntries = ctx.seeded.entries.filter((entry) => entry.uid === SHOP_UID);
    for (const { locale, ...product } of products({ shop: shopEntries })) {
      await documents(ctx.server, PRODUCT_UID, 'create', { data: product, locale });
    }

    data.products = await queryDb<Product[]>(ctx.server, PRODUCT_UID, 'findMany', {
      orderBy: { id: 'asc' },
    });
  });

  afterAll(stopAllServers);

  test('Can filter on default locale', async () => {
    const res = await rq.get('/content-manager/relations/api::shop.shop/products', {
      query: { locale: 'en', status: 'published' },
    });

    const expectedObj = relationFields(data.products[1]);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0]).toStrictEqual(expectedObj);
  });

  test('Can filter on any locale', async () => {
    const res = await rq.get('/content-manager/relations/api::shop.shop/products', {
      query: { locale: 'it', status: 'published' },
    });

    const expectedObj = relationFields(data.products[0]);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0]).toStrictEqual(expectedObj);
  });
});
