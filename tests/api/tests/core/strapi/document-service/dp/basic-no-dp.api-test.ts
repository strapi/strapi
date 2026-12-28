// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createTestInTransaction, scaffoldDatabaseReset } from '../../utils/db-reset';
import type { Fixture } from '../../utils/fixtures';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

let ctx: TestApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

const SHOP_UID: UID.ContentType = 'api::shop.shop';

const shopModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
  },
  draftAndPublish: false,
  displayName: 'Shop',
  singularName: 'shop',
  pluralName: 'shops',
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'document-service-dp-basic-no-dp',
    scaffold(app) {
      scaffoldDatabaseReset(app);
      scaffoldServerScript(app, path.join(__dirname, 'server/basic-no-dp.js'));
      scaffoldContentType(app, shopModel);
    },
    seed: {},
  });
});

afterAll(stopAllServers);

describe('Document Service relations', () => {
  describe('Create', () => {
    testInTransaction('Can create', async () => {
      // Create a new shop and check publishedAt value is a date
      const shop = await documents<Fixture>(ctx.server, SHOP_UID, 'create', {
        data: { name: 'Shop1' },
      });

      const databaseShops = await queryDb<Fixture[]>(ctx.server, SHOP_UID, 'findMany', {
        where: { documentId: shop.documentId },
      });

      // With DP disabled, publishedAt value should be a date by default
      expect(shop.name).toBe('Shop1');
      expect(shop.publishedAt).toMatch(ISO_DATE);

      // There should only be one shop in DB
      expect(databaseShops.length).toBe(1);
    });

    testInTransaction('Can not set publishedAt to null', async () => {
      // Setting publishedAt to null should be ignored
      const shop = await documents<Fixture>(ctx.server, SHOP_UID, 'create', {
        data: { name: 'Shop1', publishedAt: null },
      });
      expect(shop.publishedAt).toMatch(ISO_DATE);
    });
  });

  testInTransaction('Can update', async () => {
    // Update a shop and check publishedAt value is a date
    const shop = await documents<Fixture>(ctx.server, SHOP_UID, 'create', {
      data: { name: 'Shop1' },
    });

    const updatedShop = await documents<Fixture>(ctx.server, SHOP_UID, 'update', {
      documentId: shop.documentId,
      data: { name: 'Shop2' },
    });

    // Published version should be updated
    expect(updatedShop.name).toBe('Shop2');
    expect(updatedShop.publishedAt).toMatch(ISO_DATE);
  });

  testInTransaction('Can delete', async () => {
    // Delete a shop and check there are no other references in db
    const shop = await documents<Fixture>(ctx.server, SHOP_UID, 'create', {
      data: { name: 'Shop1' },
    });

    await documents(ctx.server, SHOP_UID, 'delete', { documentId: shop.documentId });

    // Shop should be deleted
    const databaseShops = await queryDb<Fixture[]>(ctx.server, SHOP_UID, 'findMany', {
      where: { documentId: shop.documentId },
    });
    expect(databaseShops.length).toBe(0);
  });

  testInTransaction('Can find one', async () => {
    // Find a shop and check publishedAt value is a date
    const shop = await documents<Fixture>(ctx.server, SHOP_UID, 'create', {
      data: { name: 'Shop1' },
    });

    const foundShop = await documents<Fixture>(ctx.server, SHOP_UID, 'findOne', {
      documentId: shop.documentId,
    });

    // Published version should be found
    expect(foundShop.name).toBe('Shop1');
  });

  testInTransaction('Can find many', async () => {
    // Find many shops and check publishedAt value is a date
    await documents(ctx.server, SHOP_UID, 'create', { data: { name: 'Shop1' } });
    await documents(ctx.server, SHOP_UID, 'create', { data: { name: 'Shop2' } });

    const foundShops = await documents<Fixture[]>(ctx.server, SHOP_UID, 'findMany');

    // Published versions should be found
    expect(foundShops.length).toBe(2);
    expect(foundShops[0].name).toBe('Shop1');
    expect(foundShops[1].name).toBe('Shop2');
  });

  testInTransaction('Can not call publication methods', async () => {
    const shopDocuments = await runInServer<Record<string, string>>(
      ctx.server,
      'basic-no-dp',
      'publicationMethods',
      { uid: SHOP_UID }
    );

    // publish method should not even exist in strapi.documents(uid)
    expect(shopDocuments.publish).toBe('undefined');
    expect(shopDocuments.unpublish).toBe('undefined');
    expect(shopDocuments.discardDraft).toBe('undefined');
  });
});
