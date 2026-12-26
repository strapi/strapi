import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
const data: { products: Array<{ data: { documentId: Data.DocumentID } }>; shops: unknown[] } = {
  products: [],
  shops: [],
};
let documentId1: Data.DocumentID;
let documentId2: Data.DocumentID;
const populateShop = [
  'products_ow',
  'products_oo',
  'products_mo',
  'products_om',
  'products_mm',
  'products_mw',
  'myCompo.compo_products_ow',
  'myCompo.compo_products_mw',
];

// A shop row populated with `populateShop`, as the test reads it
interface PopulatedShop {
  products_om: unknown[];
  products_mm: unknown[];
  products_mw: unknown[];
  myCompo: { compo_products_mw: unknown[] };
}

const compo = (withRelations = false) => ({
  displayName: 'compo',
  uid: 'default.compo',
  attributes: {
    name: {
      type: 'string',
    },
    ...(!withRelations
      ? {}
      : {
          compo_products_ow: {
            type: 'relation',
            relation: 'oneToOne',
            target: 'api::product.product',
          },
          compo_products_mw: {
            type: 'relation',
            relation: 'oneToMany',
            target: 'api::product.product',
          },
        }),
  },
});

const productModel = {
  attributes: {
    name: {
      type: 'string',
    },
    // The other sides the old builder (Content-Type Builder) added for the shop's targetAttributes
    shop: {
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::shop.shop',
      mappedBy: 'products_oo',
    },
    shops_mo: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::shop.shop',
      mappedBy: 'products_mo',
    },
    shop_om: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::shop.shop',
      inversedBy: 'products_om',
    },
    shops: {
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::shop.shop',
      mappedBy: 'products_mm',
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
    products_ow: {
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::product.product',
    },
    products_oo: {
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::product.product',
      inversedBy: 'shop',
    },
    products_mo: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::product.product',
      inversedBy: 'shops_mo',
    },
    products_om: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::product.product',
      mappedBy: 'shop_om',
    },
    products_mm: {
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::product.product',
      inversedBy: 'shops',
    },
    products_mw: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::product.product',
    },
    myCompo: {
      type: 'component',
      repeatable: false,
      component: 'default.compo',
    },
  },
  displayName: 'Shop',
  singularName: 'shop',
  pluralName: 'shops',
};

const createEntry = async (
  singularName: string,
  data: Record<string, unknown>,
  populate: string[]
) => {
  const { body } = await rq({
    method: 'POST',
    url: `/content-manager/collection-types/api::${singularName}.${singularName}`,
    body: data,
    qs: { populate },
  });
  return body;
};

const updateEntry = async (
  singularName: string,
  id: Data.DocumentID,
  data: Record<string, unknown>,
  populate: string[]
) => {
  const { body } = await rq({
    method: 'PUT',
    url: `/content-manager/collection-types/api::${singularName}.${singularName}/${id}`,
    body: data,
    qs: { populate },
  });
  return body;
};

describe('Relations', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-relations-cross-entity-ordering',
      scaffold(app) {
        // The old builder created the component without its relations, then added them once
        // the product existed: one scaffold writes it whole.
        scaffoldComponent(app, compo(true));
        scaffoldContentType(app, productModel);
        scaffoldContentType(app, shopModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const createdProduct1 = await createEntry('product', { name: 'Skate' }, []);
    const createdProduct2 = await createEntry('product', { name: 'Candle' }, []);
    const createdProduct3 = await createEntry('product', { name: 'Mug' }, []);

    data.products.push(createdProduct1);
    data.products.push(createdProduct2);
    data.products.push(createdProduct3);

    documentId1 = data.products[0].data.documentId;
    documentId2 = data.products[1].data.documentId;
  });

  afterAll(stopAllServers);

  describe('Update entity relations does not break other relations', () => {
    test('Update and disconnect relation does not break other relations', async () => {
      // Create 2 entries connected to the same relations
      const shops: Array<{ data: { documentId: Data.DocumentID } }> = [];

      for (let i = 0; i < 2; i += 1) {
        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_ow: { connect: [documentId1] },
            products_oo: { connect: [documentId1] },
            products_mo: { connect: [documentId1] },
            products_om: { connect: [documentId1, documentId2] },
            products_mm: { connect: [documentId1, documentId2] },
            products_mw: { connect: [documentId1, documentId2] },
            myCompo: {
              compo_products_ow: { connect: [documentId1] },
              compo_products_mw: { connect: [documentId1, documentId2] },
            },
          },
          ['myCompo']
        );
        shops.push(createdShop);
      }

      // Update shop 1 relation order
      const updatedShop1 = await updateEntry(
        'shop',
        shops[0].data.documentId,
        {
          name: 'Cazotte Shop',
          products_om: { disconnect: [documentId2] },
          products_mm: { disconnect: [documentId2] },
          products_mw: { disconnect: [documentId2] },
          myCompo: {
            compo_products_mw: { disconnect: [documentId2] },
          },
        },
        []
      );
      // The old test read nothing of this update: a failed one leaves shop2 unchanged too
      expect(updatedShop1.error).toBeUndefined();

      const updatedShop2 = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
        where: { documentId: shops[1].data.documentId },
        populate: populateShop,
      });

      // shop2 relations should be unchanged
      expect(updatedShop2.products_om).toMatchObject([
        { documentId: documentId1 },
        { documentId: documentId2 },
      ]);
      expect(updatedShop2.products_mm).toMatchObject([
        { documentId: documentId1 },
        { documentId: documentId2 },
      ]);
      expect(updatedShop2.products_mw).toMatchObject([
        { documentId: documentId1 },
        { documentId: documentId2 },
      ]);
      expect(updatedShop2.myCompo.compo_products_mw).toMatchObject([
        { documentId: documentId1 },
        { documentId: documentId2 },
      ]);
    });
  });
});
