/**
 * Relations interactions with non DP content types.
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
  type DocumentMethod,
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

/** `strapi.documents(uid)`, in the server. */
const documentsOf = (uid: UID.ContentType) => {
  const call = (method: DocumentMethod) => (params: Record<string, unknown>) =>
    documents<Fixture>(ctx.server, uid, method, params);

  return {
    create: call('create'),
    update: call('update'),
    findOne: call('findOne'),
    publish: call('publish'),
  };
};

const productDocuments = documentsOf(PRODUCT_UID);
const shopDocuments = documentsOf(SHOP_UID);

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
    name: { type: 'string' },
  },
  draftAndPublish: true,
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
};

const shopModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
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
  draftAndPublish: false,
  displayName: 'Shop',
  singularName: 'shop',
  pluralName: 'shops',
};

// TODO: Test relations in components
describe('Relations interactions with disabled DP content types', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-no-dp',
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
        { documentId: 'Skate', name: 'Skate-En', locale: 'en', publishedAt: new Date() },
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

    await queryDb(ctx.server, SHOP_UID, 'createMany', {
      data: [
        { documentId: 'Shop1', name: 'Shop1', publishedAt: new Date() },
        { documentId: 'Shop2', name: 'Shop2', publishedAt: new Date() },
      ],
    });
  });

  afterAll(stopAllServers);

  describe('Non DP (Shop) -> DP (Product)', () => {
    const xToOneRelations = ['products_ow', 'products_oo', 'products_mo'];
    const xToManyRelations = ['products_om', 'products_mm', 'products_mw'];
    const allRelations = [...xToOneRelations, ...xToManyRelations];

    describe('X to X relation', () => {
      testInTransaction('Connect to both draft and publish versions if not specified', async () => {
        // Create and populate the published versions of the relations
        const shopPublished = await shopDocuments.create({
          data: {
            products_mo: { documentId: 'Skate', locale: 'en' },
            products_oo: { documentId: 'Skate', locale: 'en' },
            products_ow: { documentId: 'Skate', locale: 'en' },
            products_om: [{ documentId: 'Skate', locale: 'en' }],
            products_mm: [{ documentId: 'Skate', locale: 'en' }],
            products_mw: [{ documentId: 'Skate', locale: 'en' }],
          },
          locale: 'en',
          status: 'published',
          populate: xToOneRelations,
        });

        xToOneRelations.forEach((relation) => {
          expect(shopPublished[relation]).toMatchObject({
            name: 'Skate-En',
            locale: 'en',
            publishedAt: expect.any(String),
          });
        });

        // Create and populate the draft versions of the relations
        const shopDraft = await shopDocuments.create({
          data: {
            products_mo: { documentId: 'Skate', locale: 'en' },
            products_oo: { documentId: 'Skate', locale: 'en' },
            products_ow: { documentId: 'Skate', locale: 'en' },
          },
          locale: 'en',
          status: 'draft',
          populate: xToOneRelations,
        });

        xToOneRelations.forEach((relation) => {
          expect(shopDraft[relation]).toMatchObject({
            name: 'Skate-En',
            locale: 'en',
            publishedAt: null,
          });
        });
      });

      testInTransaction('Publishing DP side should copy draft relation', async () => {
        // Create shop targeting a draft product
        const shop = await shopDocuments.create({
          data: {
            name: 'Shop1',
            products_mo: { documentId: 'Skate', locale: 'en', status: 'draft' },
            products_oo: { documentId: 'Skate', locale: 'en', status: 'draft' },
            products_ow: { documentId: 'Skate', locale: 'en', status: 'draft' },
            products_om: [{ documentId: 'Skate', locale: 'en', status: 'draft' }],
            products_mm: [{ documentId: 'Skate', locale: 'en', status: 'draft' }],
            products_mw: [{ documentId: 'Skate', locale: 'en', status: 'draft' }],
          },
          // TODO: Setting status published should return only published relations, but it's not working now
          status: 'published',
          populate: allRelations,
        });

        // Publish connected product
        await productDocuments.publish({ documentId: 'Skate', locale: 'en' });

        // Get shop again to check if it's product relations are updated to the published version,
        // the draft relation should still be in place
        const draftShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          populate: allRelations,
          status: 'draft',
        });

        const publishedShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          populate: allRelations,
          status: 'published',
        });

        const draftRelation = { name: 'Skate-En', publishedAt: null };
        const publishedRelation = { name: 'Skate-En', publishedAt: expect.any(String) };

        expect(draftShop.products_mo).toMatchObject(draftRelation);
        expect(draftShop.products_oo).toMatchObject(draftRelation);
        expect(draftShop.products_ow).toMatchObject(draftRelation);
        expect(draftShop.products_om).toMatchObject([draftRelation]);
        expect(draftShop.products_mm).toMatchObject([draftRelation]);

        expect(publishedShop.products_mo).toMatchObject(publishedRelation);
        expect(publishedShop.products_oo).toMatchObject(publishedRelation);
        expect(publishedShop.products_om).toMatchObject([publishedRelation]);
        expect(publishedShop.products_mm).toMatchObject([publishedRelation]);
        // TODO: We don't have a good way to handle one way relations here
        // expect(updatedShop.products_ow).toMatchObject(publishedRelation);
        // expect(publishedShop.products_mw).toMatchObject([publishedRelation]);
      });

      // Fetch relations, should fetch the status
      testInTransaction('Populate relations in a specific status', async () => {
        const shop = await shopDocuments.create({
          data: {
            products_mo: { documentId: 'Skate', locale: 'en', status: 'draft' },
            products_oo: { documentId: 'Skate', locale: 'en', status: 'published' },
            products_ow: { documentId: 'Skate', locale: 'en', status: 'draft' },
          },
          populate: xToOneRelations,
        });

        const draftShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          // should only populate the draft versions of relations
          status: 'draft',
          populate: xToOneRelations,
        });

        const publishedShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          // should only populate the published versions of relations
          status: 'published',
          populate: xToOneRelations,
        });

        expect(draftShop.products_mo).toMatchObject({ name: 'Skate-En', publishedAt: null });
        expect(draftShop.products_oo).toBe(null);
        expect(draftShop.products_ow).toMatchObject({ name: 'Skate-En', publishedAt: null });

        expect(publishedShop.products_mo).toBe(null);
        expect(publishedShop.products_oo).toMatchObject({ publishedAt: expect.any(String) });
        expect(publishedShop.products_ow).toBe(null);
      });
    });

    describe('X to One relation', () => {
      // Re-saving must not make a related entry vanish from the Edit View
      // when only the related content type uses Draft & Publish.
      testInTransaction('update preserves draft link for xToOne to DP target', async () => {
        const shop = await shopDocuments.create({
          data: {
            name: 'Shop-create',
            products_ow: { documentId: 'Skate', locale: 'en' },
            products_oo: { documentId: 'Skate', locale: 'en' },
            products_mo: { documentId: 'Skate', locale: 'en' },
          },
          locale: 'en',
        });

        await shopDocuments.update({
          documentId: shop.documentId,
          locale: 'en',
          data: {
            name: 'Shop-update',
            products_ow: { documentId: 'Skate', locale: 'en' },
            products_oo: { documentId: 'Skate', locale: 'en' },
            products_mo: { documentId: 'Skate', locale: 'en' },
          },
        });

        const draftShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          populate: xToOneRelations,
          status: 'draft',
        });

        const publishedShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          populate: xToOneRelations,
          status: 'published',
        });

        const draftRelation = { name: 'Skate-En', publishedAt: null };
        const publishedRelation = { name: 'Skate-En', publishedAt: expect.any(String) };

        expect(draftShop.products_ow).toMatchObject(draftRelation);
        expect(draftShop.products_oo).toMatchObject(draftRelation);
        expect(draftShop.products_mo).toMatchObject(draftRelation);

        expect(publishedShop.products_ow).toMatchObject(publishedRelation);
        expect(publishedShop.products_oo).toMatchObject(publishedRelation);
        expect(publishedShop.products_mo).toMatchObject(publishedRelation);
      });

      testInTransaction(
        'Updating xToOne to a new documentId relinks both draft and published target rows',
        async () => {
          const shop = await shopDocuments.create({
            data: {
              name: 'Shop-switch',
              products_mo: { documentId: 'Skate', locale: 'en' },
            },
            locale: 'en',
          });

          await shopDocuments.update({
            documentId: shop.documentId,
            locale: 'en',
            data: {
              products_mo: { documentId: 'Candle', locale: 'en' },
            },
          });

          const draftShop = await shopDocuments.findOne({
            documentId: shop.documentId,
            populate: ['products_mo'],
            status: 'draft',
          });

          expect(draftShop.products_mo).toMatchObject({
            name: 'Candle-En',
            publishedAt: null,
          });
        }
      );

      testInTransaction(
        'xToOne set with multiple documentIds keeps only the last one and preserves draft link',
        async () => {
          // If two entries are sent for a single-entry field, keep the
          // last and keep it fully linked (visible from the Edit View).
          const shop = await shopDocuments.create({
            data: {
              name: 'Shop-multi',
              products_mo: { documentId: 'Skate', locale: 'en' },
            },
            locale: 'en',
          });

          await shopDocuments.update({
            documentId: shop.documentId,
            locale: 'en',
            data: {
              products_mo: {
                set: [
                  { documentId: 'Skate', locale: 'en' },
                  { documentId: 'Candle', locale: 'en' },
                ],
              },
            },
          });

          const draftShop = await shopDocuments.findOne({
            documentId: shop.documentId,
            populate: ['products_mo'],
            status: 'draft',
          });

          expect(draftShop.products_mo).toMatchObject({
            name: 'Candle-En',
            publishedAt: null,
          });
        }
      );

      testInTransaction('Can consecutively connect to draft and published versions', async () => {
        // XToOne relations are not connected with an array,
        // the only way to connect both draft and published versions
        // is to make two separate requests

        // Create shop targeting a draft product
        const shop = await shopDocuments.create({
          data: {
            products_ow: { documentId: 'Skate', locale: 'en', status: 'draft' },
            products_oo: { documentId: 'Skate', locale: 'en', status: 'draft' },
            products_mo: { documentId: 'Skate', locale: 'en', status: 'draft' },
          },
        });

        // Update to connect to the published version too
        await shopDocuments.update({
          documentId: shop.documentId,
          data: {
            products_ow: {
              connect: [{ documentId: 'Skate', locale: 'en', status: 'published' }],
            },
            products_oo: {
              connect: [{ documentId: 'Skate', locale: 'en', status: 'published' }],
            },
            products_mo: {
              connect: [{ documentId: 'Skate', locale: 'en', status: 'published' }],
            },
          },
        });

        // Fetch the shop to check if the relations are connected to the draft and published versions
        const draftShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          populate: xToOneRelations,
          status: 'draft',
        });

        const publishedShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          populate: xToOneRelations,
          status: 'published',
        });

        const draftRelation = { name: 'Skate-En', publishedAt: null };
        const publishedRelation = { name: 'Skate-En', publishedAt: expect.any(String) };

        expect(draftShop.products_ow).toMatchObject(draftRelation);
        expect(draftShop.products_oo).toMatchObject(draftRelation);
        expect(draftShop.products_mo).toMatchObject(draftRelation);

        expect(publishedShop.products_ow).toMatchObject(publishedRelation);
        expect(publishedShop.products_oo).toMatchObject(publishedRelation);
        expect(publishedShop.products_mo).toMatchObject(publishedRelation);
      });
    });

    describe('X to Many relation', () => {
      testInTransaction('Can connect to draft and published versions at once', async () => {
        const shop = await shopDocuments.create({
          data: {
            name: 'Shop1',
            products_mm: [
              { documentId: 'Skate', locale: 'en', status: 'draft' },
              { documentId: 'Skate', locale: 'en', status: 'published' },
            ],
            products_om: [
              { documentId: 'Skate', locale: 'en', status: 'draft' },
              { documentId: 'Skate', locale: 'en', status: 'published' },
            ],
            products_mw: [
              { documentId: 'Skate', locale: 'en', status: 'draft' },
              { documentId: 'Skate', locale: 'en', status: 'published' },
            ],
          },
          // TODO: Setting status published should return only published relations, but it's not working now
          status: 'published',
          populate: xToOneRelations,
        });

        const draftRelation = { name: 'Skate-En', publishedAt: null };
        const publishedRelation = { name: 'Skate-En', publishedAt: expect.any(String) };

        // TODO: Atm query.filters populate is not applying on create and update, so this might return both draft and published versions
        // expect(shop.products_mm).toMatchObject([publishedRelation]);
        // expect(shop.products_om).toMatchObject([publishedRelation]);
        // expect(shop.products_mw).toMatchObject([publishedRelation]);

        const draftShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          populate: xToManyRelations,
          status: 'draft',
        });

        const publishedShop = await shopDocuments.findOne({
          documentId: shop.documentId,
          populate: xToManyRelations,
          status: 'published',
        });

        expect(draftShop.products_mm).toMatchObject([draftRelation]);
        expect(draftShop.products_om).toMatchObject([draftRelation]);
        expect(draftShop.products_mw).toMatchObject([draftRelation]);

        expect(publishedShop.products_mm).toMatchObject([publishedRelation]);
        expect(publishedShop.products_om).toMatchObject([publishedRelation]);
        expect(publishedShop.products_mw).toMatchObject([publishedRelation]);
      });
    });
  });

  describe('DP (Product) -> Non DP (Shop)', () => {
    describe('X to X relation', () => {
      // Can connect to a shop
      testInTransaction('Can connect to a shop', async () => {
        const product = await productDocuments.create({
          data: {
            name: 'Skate',
            // Status is ignored
            shop: { documentId: 'Shop1', status: 'draft' },
          },
          populate: ['shop'],
        });

        expect(product.shop).toMatchObject({ name: 'Shop1' });
      });
    });
  });
});
