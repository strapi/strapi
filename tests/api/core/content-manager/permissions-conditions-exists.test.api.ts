/**
 * An RBAC condition using `$exists` must give the same answer for the list (SQL, where
 * `$exists` maps to `$notNull`) and for a single document (in-memory ability check).
 * A null field counts as absent on both sides, and so does a field inside an empty repeatable
 * component (the SQL LEFT JOIN gives one row where it is NULL).
 */
import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

import type { Core, Data, UID } from '@strapi/types';

const uid: UID.ContentType = 'api::product.product';
const baseUrl = `/content-manager/collection-types/${uid}`;

const itemComponent = {
  displayName: 'item',
  attributes: {
    price: { type: 'integer' },
  },
};

const productModel = {
  singularName: 'product',
  pluralName: 'products',
  displayName: 'Product',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
    price: { type: 'integer' },
    items: { type: 'component', component: 'default.item', repeatable: true },
  },
};

const customConditions = [
  {
    displayName: 'Has price',
    name: 'has-price',
    plugin: 'test',
    handler: () => ({ price: { $exists: true } }),
  },
  {
    displayName: 'Has no price',
    name: 'has-no-price',
    plugin: 'test',
    handler: () => ({ price: { $exists: false } }),
  },
  {
    displayName: 'Has an item without price',
    name: 'has-item-without-price',
    plugin: 'test',
    handler: () => ({ 'items.price': { $exists: false } }),
  },
];

// An explicit field list: with none, the list returns every field whatever the in-memory check
// says, so it cannot catch the two sides disagreeing.
const readPermission = (condition: string) => ({
  action: 'plugin::content-manager.explorer.read',
  subject: uid,
  properties: { fields: ['name', 'price', 'items.price'] },
  conditions: [condition],
});

describe('Admin Permissions - $exists conditions', () => {
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  const builder = createTestBuilder();

  let adminRq: Awaited<ReturnType<typeof createAuthRequest>>;
  let hasPriceRq: Awaited<ReturnType<typeof createAuthRequest>>;
  let hasNoPriceRq: Awaited<ReturnType<typeof createAuthRequest>>;
  let hasItemWithoutPriceRq: Awaited<ReturnType<typeof createAuthRequest>>;

  const roleIds: Data.ID[] = [];
  const userIds: Data.ID[] = [];

  const products: Record<
    'priced' | 'unpriced' | 'noItems' | 'pricedItems',
    { name: string; documentId?: Data.DocumentID }
  > = {
    priced: { name: 'Priced' },
    unpriced: { name: 'Unpriced' },
    noItems: { name: 'No items' },
    pricedItems: { name: 'Priced items' },
  };

  const createUserWithCondition = async (email: string, condition: string) => {
    const role = await utils.createRole({ name: email, description: condition });
    await utils.assignPermissionsToRole(role.id, [readPermission(condition)]);
    roleIds.push(role.id);

    const user = await utils.createUser({
      firstname: 'Test',
      lastname: 'User',
      email,
      password: 'fooBar42',
      roles: [role.id],
    });
    userIds.push(user.id);

    return createAuthRequest({ strapi, userInfo: user });
  };

  const listDocumentIds = async (rq: typeof adminRq) => {
    const res = await rq({ method: 'GET', url: baseUrl });
    expect(res.statusCode).toBe(200);
    return res.body.results.map((entry: { documentId: Data.DocumentID }) => entry.documentId);
  };

  beforeAll(async () => {
    await builder.addComponent(itemComponent).addContentType(productModel).build();

    strapi = await createStrapiInstance({
      bootstrap({ strapi }: { strapi: Core.Strapi }) {
        return strapi.service('admin::permission').conditionProvider.registerMany(customConditions);
      },
    });
    utils = createUtils(strapi);
    adminRq = await createAuthRequest({ strapi });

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

    hasPriceRq = await createUserWithCondition('has-price@test.com', 'plugin::test.has-price');
    hasNoPriceRq = await createUserWithCondition(
      'has-no-price@test.com',
      'plugin::test.has-no-price'
    );
    hasItemWithoutPriceRq = await createUserWithCondition(
      'has-item-without-price@test.com',
      'plugin::test.has-item-without-price'
    );
  });

  afterAll(async () => {
    await utils.deleteUsersById(userIds);
    await utils.deleteRolesById(roleIds);

    await strapi.destroy();
    await builder.cleanup();
  });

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
