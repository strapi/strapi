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

interface Entry {
  id: Data.ID;
  documentId: Data.DocumentID;
  name: string;
  locale: string;
  publishedAt: string | null;
  updatedAt: string;
}

let ctx: TestApp;
let rq: Client;
const data: { products: Entry[]; shops: Entry[] } = {
  products: [],
  shops: [],
};

const shops = [
  {
    name: 'mercato',
    locale: 'it',
  },
  {
    name: 'market',
    locale: 'en',
  },
];

const products = ({ shop: shops }: { shop: Array<{ id: Data.ID }> }) => {
  const entries = [
    {
      name: 'pomodoro',
      shops: [shops[0].id],
      locale: 'it',
    },
    {
      name: 'apple',
      shops: [shops[1].id],
      locale: 'en',
    },
  ];

  return entries;
};

describe('i18n - Find existing relations', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-find-existing-relations',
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

    data.shops = await queryDb<Entry[]>(ctx.server, SHOP_UID, 'findMany', {
      orderBy: { id: 'asc' },
    });
    for (const { locale, ...product } of products({ shop: data.shops })) {
      await documents(ctx.server, PRODUCT_UID, 'create', { data: product, locale });
    }

    data.products = await queryDb<Entry[]>(ctx.server, PRODUCT_UID, 'findMany', {
      orderBy: { id: 'asc' },
    });
  });

  afterAll(stopAllServers);

  test('Get Italian product for italian shop filter on any locale', async () => {
    const res = await rq.get(
      `/content-manager/relations/api::shop.shop/${data.shops[0].documentId}/products`,
      {
        query: {
          locale: 'it',
          status: 'published',
        },
      }
    );

    const { id, documentId, name, publishedAt, updatedAt, locale } = data.products[0];
    const expectedObj = {
      documentId,
      id,
      name,
      locale,
      publishedAt,
      updatedAt,
    };

    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0]).toStrictEqual(expectedObj);
  });

  test('Get english product for english shop', async () => {
    const res = await rq.get(
      `/content-manager/relations/api::shop.shop/${data.shops[1].documentId}/products`,
      {
        query: {
          locale: 'en',
          status: 'published',
        },
      }
    );

    const { id, documentId, name, publishedAt, updatedAt, locale } = data.products[1];
    const expectedObj = {
      documentId,
      id,
      name,
      locale,
      publishedAt,
      updatedAt,
    };

    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0]).toStrictEqual(expectedObj);
  });
});
