/**
 * An RBAC condition using `$exists` must give the same answer for the list (SQL, where
 * `$exists` maps to `$notNull`) and for a single document (in-memory ability check).
 * A null field counts as absent on both sides, and so does a field inside an empty repeatable
 * component (the SQL LEFT JOIN gives one row where it is NULL).
 */
import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const uid: UID.ContentType = 'api::product.product';
const baseUrl = `/content-manager/collection-types/${uid}`;

// An explicit field list: with none, the list returns every field whatever the in-memory check
// says, so it cannot catch the two sides disagreeing.
const roleFor = (code: string, condition: string) => ({
  name: code,
  code,
  description: condition,
  permissions: [
    {
      action: 'plugin::content-manager.explorer.read',
      subject: uid,
      properties: { fields: ['name', 'price', 'items.price'] },
      conditions: [condition],
    },
  ],
});

const conditionedUsers = {
  hasPrice: {
    email: 'has-price@test.com',
    role: roleFor('exists-has-price', 'plugin::test.has-price'),
  },
  hasNoPrice: {
    email: 'has-no-price@test.com',
    role: roleFor('exists-has-no-price', 'plugin::test.has-no-price'),
  },
  hasItemWithoutPrice: {
    email: 'has-item-without-price@test.com',
    role: roleFor('exists-has-item-without-price', 'plugin::test.has-item-without-price'),
  },
};

const seededUsers = Object.values(conditionedUsers).map(({ email, role }) => ({
  firstname: 'Test',
  lastname: 'User',
  email,
  password: 'fooBar42',
  roles: [role.code],
}));

describe('Admin Permissions - $exists conditions', () => {
  let ctx: TestApp;
  let adminRq: Rq;
  let hasPriceRq: Rq;
  let hasNoPriceRq: Rq;
  let hasItemWithoutPriceRq: Rq;

  const products: Record<
    'priced' | 'unpriced' | 'noItems' | 'pricedItems',
    { name: string; documentId?: Data.DocumentID }
  > = {
    priced: { name: 'Priced' },
    unpriced: { name: 'Unpriced' },
    noItems: { name: 'No items' },
    pricedItems: { name: 'Priced items' },
  };

  const listDocumentIds = async (rq: Rq) => {
    const res = await rq({ method: 'GET', url: baseUrl });
    expect(res.statusCode).toBe(200);
    return res.body.results.map((entry: { documentId: Data.DocumentID }) => entry.documentId);
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-permissions-conditions-exists',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: 'default.item',
          displayName: 'item',
          attributes: { price: { type: 'integer' } },
        });
        scaffoldContentType(app, {
          singularName: 'product',
          pluralName: 'products',
          displayName: 'Product',
          draftAndPublish: false,
          attributes: {
            name: { type: 'string' },
            price: { type: 'integer' },
            items: { type: 'component', component: 'default.item', repeatable: true },
          },
        });
        // Registers the custom conditions at bootstrap
        scaffoldServerScript(app, path.join(__dirname, 'server/permissions-conditions-exists.js'));
      },
      seed: {
        adminRoles: Object.values(conditionedUsers).map(({ role }) => role),
        adminUsers: [SUPER_ADMIN, ...seededUsers],
      },
    });

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const priced = await adminRq({
      method: 'POST',
      url: baseUrl,
      body: { name: products.priced.name, price: 10 },
    });
    expect(priced.statusCode).toBe(201);
    products.priced.documentId = priced.body.data.documentId;

    const unpriced = await adminRq({
      method: 'POST',
      url: baseUrl,
      body: { name: products.unpriced.name, price: null },
    });
    expect(unpriced.statusCode).toBe(201);
    expect(unpriced.body.data.price).toBeNull();
    products.unpriced.documentId = unpriced.body.data.documentId;

    const noItems = await adminRq({
      method: 'POST',
      url: baseUrl,
      body: { name: products.noItems.name, price: 10, items: [] },
    });
    expect(noItems.statusCode).toBe(201);
    products.noItems.documentId = noItems.body.data.documentId;

    const pricedItems = await adminRq({
      method: 'POST',
      url: baseUrl,
      body: { name: products.pricedItems.name, price: 10, items: [{ price: 1 }, { price: 2 }] },
    });
    expect(pricedItems.statusCode).toBe(201);
    products.pricedItems.documentId = pricedItems.body.data.documentId;

    const userRq = async (email: string) =>
      asRq(await createAdminClient(ctx.server, { email, password: 'fooBar42' }));

    hasPriceRq = await userRq(conditionedUsers.hasPrice.email);
    hasNoPriceRq = await userRq(conditionedUsers.hasNoPrice.email);
    hasItemWithoutPriceRq = await userRq(conditionedUsers.hasItemWithoutPrice.email);
  });

  afterAll(stopAllServers);

  describe('$exists: true', () => {
    test('the list shows only the products with a price', async () => {
      expect((await listDocumentIds(hasPriceRq)).sort()).toEqual(
        [
          products.priced.documentId,
          products.noItems.documentId,
          products.pricedItems.documentId,
        ].sort()
      );
    });

    test('the product with a price can be opened', async () => {
      const res = await hasPriceRq({
        method: 'GET',
        url: `${baseUrl}/${products.priced.documentId}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({ name: products.priced.name, price: 10 });
    });

    test('the product with a null price cannot be opened', async () => {
      const res = await hasPriceRq({
        method: 'GET',
        url: `${baseUrl}/${products.unpriced.documentId}`,
      });

      expect(res.statusCode).toBe(403);
    });
  });

  describe('$exists: false', () => {
    test('the list shows only the product with a null price, with its fields', async () => {
      const res = await hasNoPriceRq({ method: 'GET', url: baseUrl });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0]).toMatchObject({
        documentId: products.unpriced.documentId,
        name: products.unpriced.name,
      });
    });

    test('the product with a null price can be opened', async () => {
      const res = await hasNoPriceRq({
        method: 'GET',
        url: `${baseUrl}/${products.unpriced.documentId}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({ name: products.unpriced.name, price: null });
    });

    test('the product with a price cannot be opened', async () => {
      const res = await hasNoPriceRq({
        method: 'GET',
        url: `${baseUrl}/${products.priced.documentId}`,
      });

      expect(res.statusCode).toBe(403);
    });
  });

  // A field inside a repeatable component: products created without items have none either.
  describe("'items.price': { $exists: false }", () => {
    test('the list shows the products with no items, with their fields', async () => {
      const res = await hasItemWithoutPriceRq({ method: 'GET', url: baseUrl });

      expect(res.statusCode).toBe(200);

      const byDocumentId = new Map(
        res.body.results.map((entry: { documentId: Data.DocumentID }) => [entry.documentId, entry])
      );

      expect([...byDocumentId.keys()].sort()).toEqual(
        [
          products.priced.documentId,
          products.unpriced.documentId,
          products.noItems.documentId,
        ].sort()
      );
      expect(byDocumentId.get(products.noItems.documentId)).toMatchObject({
        name: products.noItems.name,
      });
    });

    test('the product with no items can be opened', async () => {
      const res = await hasItemWithoutPriceRq({
        method: 'GET',
        url: `${baseUrl}/${products.noItems.documentId}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({ name: products.noItems.name, items: [] });
    });

    test('the product whose items all have a price cannot be opened', async () => {
      const res = await hasItemWithoutPriceRq({
        method: 'GET',
        url: `${baseUrl}/${products.pricedItems.documentId}`,
      });

      expect(res.statusCode).toBe(403);
    });
  });
});
