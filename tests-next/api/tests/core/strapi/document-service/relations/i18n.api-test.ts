/**
 * Relations interactions with i18n.
 *
 * TODO: Move to i18n tests
 * TODO: Test for every relation type
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createTestInTransaction, scaffoldDatabaseReset } from '../../utils/db-reset';
import type { Fixture } from '../../utils/fixtures';

let ctx: TestApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

const PRODUCT_UID: UID.ContentType = 'api::product.product';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const SHOP_UID: UID.ContentType = 'api::shop.shop';

const productModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    tag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
    },
    // The other sides of the shop's relations
    shop: {
      type: 'relation',
      relation: 'oneToOne',
      target: SHOP_UID,
      mappedBy: 'products_oo',
    },
    shops_mo: {
      type: 'relation',
      relation: 'oneToMany',
      target: SHOP_UID,
      mappedBy: 'products_mo',
    },
    shop_om: {
      type: 'relation',
      relation: 'manyToOne',
      target: SHOP_UID,
      inversedBy: 'products_om',
    },
    shops: {
      type: 'relation',
      relation: 'manyToMany',
      target: SHOP_UID,
      mappedBy: 'products_mm',
    },
  },
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  draftAndPublish: true,
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
};

const tagModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
  },
  draftAndPublish: true,
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
};

const shopModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    products_ow: {
      type: 'relation',
      relation: 'oneToOne',
      target: PRODUCT_UID,
    },
    products_oo: {
      type: 'relation',
      relation: 'oneToOne',
      target: PRODUCT_UID,
      inversedBy: 'shop',
    },
    products_mo: {
      type: 'relation',
      relation: 'manyToOne',
      target: PRODUCT_UID,
      inversedBy: 'shops_mo',
    },
    products_om: {
      type: 'relation',
      relation: 'oneToMany',
      target: PRODUCT_UID,
      mappedBy: 'shop_om',
    },
    products_mm: {
      type: 'relation',
      relation: 'manyToMany',
      target: PRODUCT_UID,
      inversedBy: 'shops',
    },
    products_mw: {
      type: 'relation',
      relation: 'oneToMany',
      target: PRODUCT_UID,
    },
  },
  draftAndPublish: true,
  displayName: 'Shop',
  singularName: 'shop',
  pluralName: 'shops',
};

describe('Document Service relations', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-i18n',
      scaffold(app) {
        scaffoldDatabaseReset(app);
        [tagModel, productModel, shopModel].forEach((model) => scaffoldContentType(app, model));
      },
      seed: { locales: [{ name: 'Es', code: 'es' }] },
    });

    // PRODUCTS
    await queryDb(ctx.server, PRODUCT_UID, 'createMany', {
      data: [
        { documentId: 'Skate', name: 'Skate-En', locale: 'en', publishedAt: null },
        { documentId: 'Skate', name: 'Skate-Es', locale: 'es', publishedAt: null },
        { documentId: 'Candle', name: 'Candle-En', locale: 'en', publishedAt: null },
        { documentId: 'Candle', name: 'Candle-Es', locale: 'es', publishedAt: null },
        { documentId: 'Mug', name: 'Mug-En', locale: 'en', publishedAt: null },
        { documentId: 'Mug', name: 'Mug-Es', locale: 'es', publishedAt: null },
      ],
    });

    // TAGS
    await queryDb(ctx.server, TAG_UID, 'createMany', {
      data: [
        { documentId: 'Tag1', name: 'Tag1', publishedAt: null },
        { documentId: 'Tag2', name: 'Tag2', publishedAt: null },
        { documentId: 'Tag3', name: 'Tag3', publishedAt: null },
      ],
    });
  });

  afterAll(stopAllServers);

  describe('Non i18n Content Type (Shop) -> i18n Content Type (Product)', () => {
    describe('X to One', () => {
      testInTransaction.skip('Can connect multiple product locales to the same shop', async () => {
        const document = await documents<Fixture>(ctx.server, SHOP_UID, 'create', {
          // If we can connect multiple locales, should we allow an array of relations to connect on xToOne relations?
          data: {
            // Can connect same document with different locales, but not other documents
            products_oo: [
              // TODO: Prevent connecting other documents if this is an array?
              { documentId: 'Skate', locale: 'en' },
              { documentId: 'Skate', locale: 'es' },
            ],
            // Can connect same document with different locales, but not other documents
            products_mo: [
              { documentId: 'Skate', locale: 'en' },
              { documentId: 'Skate', locale: 'es' },
            ],
          },
          populate: {
            products_oo: true,
            products_mo: true,
          },
        });

        expect(document).toMatchObject({
          name: 'test',
          // The response of oo is normally an array, how do we prevent this?
          products_oo: [{ name: 'Skate-En' }, { name: 'Skate-Es' }],
          products_mo: [{ name: 'Skate-En' }, { name: 'Skate-Es' }],
        });
      });

      testInTransaction.skip('Connecting multiple documents should throw an error', async () => {
        await expect(
          documents(ctx.server, SHOP_UID, 'create', {
            data: {
              products_oo: [
                { documentId: 'Skate', locale: 'en' },
                { documentId: 'Candle', locale: 'en' },
              ],
            },
          })
        ).rejects.toThrowError('Only one document can be connected to a one to one relation');
      });
    });

    describe('X to Many', () => {
      testInTransaction('Can connect to single locale', async () => {
        const document = await documents<Fixture>(ctx.server, SHOP_UID, 'create', {
          data: {
            name: 'test',
            products_mm: [
              { documentId: 'Skate', locale: 'en' },
              { documentId: 'Candle', locale: 'en' },
            ],
          },
          populate: {
            products_mm: true,
          },
        });

        expect(document).toMatchObject({
          name: 'test',
          products_mm: [{ name: 'Skate-En' }, { name: 'Candle-En' }],
        });
      });

      testInTransaction('Can connect to multiple locales', async () => {
        const document = await documents<Fixture>(ctx.server, SHOP_UID, 'create', {
          data: {
            name: 'test',
            products_mm: [
              { documentId: 'Skate', locale: 'en' },
              { documentId: 'Skate', locale: 'es' },
            ],
          },
          populate: {
            products_mm: true,
          },
        });

        expect(document).toMatchObject({
          name: 'test',
          products_mm: [{ name: 'Skate-En' }, { name: 'Skate-Es' }],
        });
      });
    });
  });

  describe('i18n Content Type (Product) -> Non i18n Content Type (Tag)', () => {
    testInTransaction('Can create a document with relations', async () => {
      const document = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
        data: {
          name: 'Skate',
          tag: { documentId: 'Tag1', locale: null },
        },
        populate: {
          tag: true,
        },
        locale: 'en',
      });

      expect(document).toMatchObject({
        name: 'Skate',
        tag: { name: 'Tag1' },
      });
    });
  });
});
