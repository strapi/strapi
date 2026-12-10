import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers, type AdminPermission } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
// Requests
let rq: Rq;
let rqRestricted: Rq;
let rqPermissive: Rq;
// Entries
let product: { id: Data.ID; documentId: Data.DocumentID; name: string };
let shop: { documentId: Data.DocumentID };
let user: { documentId: Data.DocumentID };

// The password of the seeded admin users
const password = 'Testing123!';

const populateShop = ['products'];

const productModel = {
  attributes: {
    name: {
      type: 'string',
    },
    // The other side the old builder (Content-Type Builder) added for the shop's targetAttribute
    shops: {
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::shop.shop',
      mappedBy: 'products',
    },
  },
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
  description: '',
};

const shopModel = {
  attributes: {
    name: {
      type: 'string',
    },
    products: {
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::product.product',
      inversedBy: 'shops',
    },
  },
  displayName: 'Shop',
  singularName: 'shop',
  pluralName: 'shops',
};

const createEntry = async (
  model: UID.ContentType,
  data: Record<string, unknown>,
  populate?: string[]
) => {
  const { body } = await rq({
    method: 'POST',
    url: `/content-manager/collection-types/${model}`,
    body: data,
    qs: { populate },
  });

  return body;
};

const getRelations = async (
  rq: Rq,
  uid: UID.ContentType,
  field: string,
  id: Data.DocumentID,
  params: Record<string, unknown> = {}
) => {
  return rq({
    method: 'GET',
    url: `/content-manager/relations/${uid}/${id}/${field}`,
    qs: params,
  });
};

// The role and the admin user the old test created with the admin services, as seed plan entries
const createUserAndRole = (userName: string, permissions: AdminPermission[]) => ({
  role: {
    name: `role-${userName}`,
    code: `role-${userName}`,
    description: `Role with restricted permissions for ${userName}`,
    permissions,
  },
  user: {
    firstname: userName,
    lastname: 'User',
    email: `${userName}.user@strapi.io`,
    password,
    roles: [`role-${userName}`],
  },
});

const createReq = async (userName: string) =>
  asRq(await createAdminClient(ctx.server, { email: `${userName}.user@strapi.io`, password }));

describe('Relation permissions', () => {
  const fixtures = [
    createUserAndRole('restricted', [
      // Can read shops but not products
      {
        action: 'plugin::content-manager.explorer.read',
        subject: 'api::shop.shop',
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: 'plugin::users-permissions.user',
      },
      {
        action: 'plugin::users-permissions.roles.read',
      },
    ]),
    createUserAndRole('permissive', [
      // Can read shops and products
      {
        action: 'plugin::content-manager.explorer.read',
        subject: 'api::shop.shop',
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: 'api::product.product',
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: 'plugin::users-permissions.user',
      },
      {
        action: 'plugin::users-permissions.roles.read',
      },
    ]),
  ];

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-relations-permissions',
      scaffold(app) {
        scaffoldContentType(app, productModel);
        scaffoldContentType(app, shopModel);
      },
      seed: {
        adminRoles: fixtures.map((fixture) => fixture.role),
        adminUsers: [SUPER_ADMIN, ...fixtures.map((fixture) => fixture.user)],
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    rqRestricted = await createReq('restricted');
    rqPermissive = await createReq('permissive');

    const productEntry = await createEntry('api::product.product', { name: 'Skate' });
    product = productEntry.data;

    const shopEntry = await createEntry(
      'api::shop.shop',
      { name: 'Shop', products: [product.documentId] },
      populateShop
    );
    shop = shopEntry.data;

    user = await createEntry('plugin::users-permissions.user', {
      username: 'Alice',
      email: 'test-relations@strapi.io',
      password: '1234-never-gonna-hack-you-up',
      role: 1,
    });
  });

  afterAll(stopAllServers);

  test('Permissive user can read shop products mainField', async () => {
    const { body: products } = await getRelations(
      rqPermissive,
      'api::shop.shop',
      'products',
      shop.documentId
    );

    // The main field should be in here
    expect(products.results).toHaveLength(1);
    // The main field should be visible
    expect(products.results[0].name).toBe(product.name);
  });

  /**
   * Prevent relations being loaded without the main field if user has appropriate permissions.
   * Ref: https://github.com/strapi/strapi/issues/19625
   */
  test('Permissive user can read multiple pages of shop products', async () => {
    // Add more products
    const products: Data.ID[] = [];

    for (let i = 0; i < 10; i += 1) {
      const productEntry = await createEntry('api::product.product', { name: `Product ${i}` });
      products.push(productEntry.data.id);
    }

    const shop = await createEntry('api::shop.shop', { name: 'Shop', products }, populateShop);

    const { body: firstPage } = await getRelations(
      rqPermissive,
      'api::shop.shop',
      'products',
      shop.data.documentId,
      { page: 1, pageSize: 5 }
    );

    expect(firstPage.results).toHaveLength(5);
    // Expect results to have the name field (main field)
    expect(firstPage.results[0].name).toBeDefined();

    const { body: secondPage } = await getRelations(
      rqPermissive,
      'api::shop.shop',
      'products',
      shop.data.documentId,
      { page: 2, pageSize: 5 }
    );

    expect(secondPage.results).toHaveLength(5);
    // Expect results to have the name field (main field)
    expect(secondPage.results[0].name).toBeDefined();
  });

  test('Restricted user cannot read shop products mainField', async () => {
    const { body: products } = await getRelations(
      rqRestricted,
      'api::shop.shop',
      'products',
      shop.documentId
    );

    expect(products.results).toHaveLength(1);
    // The main field should not be visible
    expect(products.results[0].name).toBeUndefined();
    expect(products.results[0].id).toBe(product.id);
  });

  /**
   * Test hardcoded condition to populate the user role names
   * if the user has the permission to read users
   */
  test('Restricted user can read user role names', async () => {
    const { body: role } = await getRelations(
      rqRestricted,
      'plugin::users-permissions.user',
      'role',
      user.documentId
    );

    // The main field should be visible
    expect(role.results?.[0].name).toBe('Authenticated');
  });
});
