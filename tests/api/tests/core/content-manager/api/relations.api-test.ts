import type { Data, UID } from '@strapi/types';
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
const data: { products: Array<{ id: Data.ID; documentId: Data.DocumentID }>; shops: unknown[] } = {
  products: [],
  shops: [],
};

let id1: Data.ID;
let id2: Data.ID;
let id3: Data.ID;
let id4: Data.ID;
let id5: Data.ID;

let docid1: Data.DocumentID;
let docid2: Data.DocumentID;
let docid3: Data.DocumentID;
let docid4: Data.DocumentID;
let docid5: Data.DocumentID;

const testCases = [
  ['documentId object format ([{ documentId: "123f" }, { documentId: "54ed" }])', 'docIdObject'],
  ['id object format ([{ id: 1 }, { id: 2 }])', 'idObject'],
  ['documentId directly (["1faw23", "2fawe"])', 'docId'],
];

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

// A shop row populated with `populateShop`, as the tests read it
interface PopulatedShop {
  products_ow: unknown;
  products_oo: unknown;
  products_mo: unknown;
  products_om: unknown[];
  products_mm: unknown[];
  products_mw: unknown[];
  myCompo: { compo_products_ow: unknown; compo_products_mw: unknown[] };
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
  populate?: string[]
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
  populate?: string[]
) => {
  const { body } = await rq({
    method: 'PUT',
    url: `/content-manager/collection-types/api::${singularName}.${singularName}/${id}`,
    body: data,
    qs: { populate },
  });
  return body;
};

const getRelations = async (uid: UID.Schema, field: string, id: Data.ID | Data.DocumentID) => {
  const res = await rq({
    method: 'GET',
    url: `/content-manager/relations/${uid}/${id}/${field}`,
  });

  return res.body;
};

const mapRelationsByMode = (
  mode: string,
  docids: Data.DocumentID | Data.DocumentID[],
  ids: Data.ID | Data.ID[]
) => {
  if (mode === 'docIdObject') {
    if (Array.isArray(docids)) {
      return docids.map((id) => {
        return {
          documentId: id,
        };
      });
    }
    return { documentId: docids };
  }
  if (mode === 'idObject') {
    if (Array.isArray(ids)) {
      return ids.map((id) => {
        return {
          id,
        };
      });
    }
    return { id: ids };
  }
  if (mode === 'docId') {
    return docids;
  }
};

describe('Relations', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-relations',
      scaffold(app) {
        // The old builder created the component without its relations, then added them once
        // the product existed: one scaffold writes it whole.
        scaffoldComponent(app, compo(true));
        scaffoldContentType(app, productModel);
        scaffoldContentType(app, shopModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const createdProduct1 = await createEntry('product', { name: 'Skate' });
    const createdProduct2 = await createEntry('product', { name: 'Candle' });
    const createdProduct3 = await createEntry('product', { name: 'Mug' });
    const createdProduct4 = await createEntry('product', { name: 'Book' });
    const createdProduct5 = await createEntry('product', { name: 'Lamp' });

    data.products.push(createdProduct1.data);
    data.products.push(createdProduct2.data);
    data.products.push(createdProduct3.data);
    data.products.push(createdProduct4.data);
    data.products.push(createdProduct5.data);

    docid1 = data.products[0].documentId;
    docid2 = data.products[1].documentId;
    docid3 = data.products[2].documentId;
    docid4 = data.products[3].documentId;
    docid5 = data.products[4].documentId;

    id1 = data.products[0].id;
    id2 = data.products[1].id;
    id3 = data.products[2].id;
    id4 = data.products[3].id;
    id5 = data.products[4].id;
  });

  afterAll(stopAllServers);

  describe.each([['connect'], ['set']])(
    'Create an entity with relations using %s',
    (connectOrSet) => {
      describe.each(testCases)('ids being %s', (name, mode) => {
        test('In one order', async () => {
          const oneRelation = mapRelationsByMode(mode, [docid1], [id1]);
          const manyRelations = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

          const shop = await createEntry(
            'shop',
            {
              name: 'Cazotte Shop',
              products_ow: { [connectOrSet]: oneRelation },
              products_oo: { [connectOrSet]: oneRelation },
              products_mo: { [connectOrSet]: oneRelation },
              products_om: { [connectOrSet]: manyRelations },
              products_mm: { [connectOrSet]: manyRelations },
              products_mw: { [connectOrSet]: manyRelations },
              myCompo: {
                compo_products_ow: { [connectOrSet]: oneRelation },
                compo_products_mw: { [connectOrSet]: manyRelations },
              },
            },
            populateShop
          );

          let res;
          const expectedOneRelation = mode === 'idObject' ? { id: id1 } : { documentId: docid1 };
          const expectedManyRelations =
            mode === 'idObject'
              ? [{ id: id2 }, { id: id1 }]
              : [{ documentId: docid2 }, { documentId: docid1 }];

          res = await getRelations('default.compo', 'compo_products_mw', shop.data.myCompo.id);
          expect(res.results).toMatchObject(expectedManyRelations);

          res = await getRelations('default.compo', 'compo_products_ow', shop.data.myCompo.id);
          expect(res.results).toMatchObject([expectedOneRelation]);

          res = await getRelations('api::shop.shop', 'products_mm', shop.data.documentId);
          expect(res.results).toMatchObject(expectedManyRelations);

          res = await getRelations('api::shop.shop', 'products_mo', shop.data.documentId);
          expect(res.results).toMatchObject([expectedOneRelation]);

          res = await getRelations('api::shop.shop', 'products_mw', shop.data.documentId);
          expect(res.results).toMatchObject(expectedManyRelations);

          res = await getRelations('api::shop.shop', 'products_om', shop.data.documentId);
          expect(res.results).toMatchObject(expectedManyRelations);

          res = await getRelations('api::shop.shop', 'products_oo', shop.data.documentId);
          expect(res.results).toMatchObject([expectedOneRelation]);

          res = await getRelations('api::shop.shop', 'products_ow', shop.data.documentId);
          expect(res.results).toMatchObject([expectedOneRelation]);
        });

        test('In reversed order', async () => {
          const oneRelation = mapRelationsByMode(mode, [docid1], [id1]);
          const manyRelations = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

          if (!Array.isArray(manyRelations)) {
            // Noop for type narrowing
            return;
          }
          manyRelations.reverse();

          const shop = await createEntry(
            'shop',
            {
              name: 'Cazotte Shop',
              products_ow: { [connectOrSet]: oneRelation },
              products_oo: { [connectOrSet]: oneRelation },
              products_mo: { [connectOrSet]: oneRelation },
              products_om: { [connectOrSet]: manyRelations },
              products_mm: { [connectOrSet]: manyRelations },
              products_mw: { [connectOrSet]: manyRelations },
              myCompo: {
                compo_products_ow: { [connectOrSet]: oneRelation },
                compo_products_mw: { [connectOrSet]: manyRelations },
              },
            },
            populateShop
          );

          let res;
          const expectedOneRelation = mode === 'idObject' ? { id: id1 } : { documentId: docid1 };
          const expectedManyRelations =
            mode === 'idObject'
              ? [{ id: id1 }, { id: id2 }]
              : [{ documentId: docid1 }, { documentId: docid2 }];

          res = await getRelations('default.compo', 'compo_products_mw', shop.data.myCompo.id);
          expect(res.results).toMatchObject(expectedManyRelations);

          res = await getRelations('default.compo', 'compo_products_ow', shop.data.myCompo.id);
          expect(res.results).toMatchObject([expectedOneRelation]);

          res = await getRelations('api::shop.shop', 'products_mm', shop.data.documentId);
          expect(res.results).toMatchObject(expectedManyRelations);

          res = await getRelations('api::shop.shop', 'products_mo', shop.data.documentId);
          expect(res.results).toMatchObject([expectedOneRelation]);

          res = await getRelations('api::shop.shop', 'products_mw', shop.data.documentId);
          expect(res.results).toMatchObject(expectedManyRelations);

          res = await getRelations('api::shop.shop', 'products_om', shop.data.documentId);
          expect(res.results).toMatchObject(expectedManyRelations);

          res = await getRelations('api::shop.shop', 'products_oo', shop.data.documentId);
          expect(res.results).toMatchObject([expectedOneRelation]);

          res = await getRelations('api::shop.shop', 'products_ow', shop.data.documentId);
          expect(res.results).toMatchObject([expectedOneRelation]);
        });
      });
    }
  );

  describe('Update an entity relations', () => {
    describe.each(testCases)('ids being %s', (name, mode) => {
      test('Adding id3', async () => {
        const oneRelation = mapRelationsByMode(mode, [docid1], [id1]);
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_ow: { connect: oneRelation },
            products_oo: { connect: oneRelation },
            products_mo: { connect: oneRelation },
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_ow: { connect: oneRelation },
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToAdd = mapRelationsByMode(mode, [docid3], [id3]);

        const updatedShop = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_ow: { connect: relationToAdd },
            products_oo: { connect: relationToAdd },
            products_mo: { connect: relationToAdd },
            products_om: { connect: relationToAdd },
            products_mm: { connect: relationToAdd },
            products_mw: { connect: relationToAdd },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_ow: { connect: relationToAdd },
              compo_products_mw: { connect: relationToAdd },
            },
          },
          populateShop
        );

        let res;
        res = await getRelations('default.compo', 'compo_products_mw', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([
          { documentId: docid3 },
          { documentId: docid2 },
          { documentId: docid1 },
        ]);

        res = await getRelations('default.compo', 'compo_products_ow', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_mm', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid3 },
          { documentId: docid2 },
          { documentId: docid1 },
        ]);

        res = await getRelations('api::shop.shop', 'products_mo', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_mw', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid3 },
          { documentId: docid2 },
          { documentId: docid1 },
        ]);

        res = await getRelations('api::shop.shop', 'products_om', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid3 },
          { documentId: docid2 },
          { documentId: docid1 },
        ]);

        res = await getRelations('api::shop.shop', 'products_oo', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_ow', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);
      });

      test('Adding docid3 & removing docid1', async () => {
        const oneRelation = mapRelationsByMode(mode, [docid1], [id1]);
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_ow: { connect: oneRelation },
            products_oo: { connect: oneRelation },
            products_mo: { connect: oneRelation },
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_ow: { connect: oneRelation },
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToAdd = mapRelationsByMode(mode, [docid3], [id3]);
        const relationToRemove = mapRelationsByMode(mode, [docid1], [id1]);

        const updatedShop = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_ow: { connect: relationToAdd, disconnect: relationToRemove },
            products_oo: { connect: relationToAdd, disconnect: relationToRemove },
            products_mo: { connect: relationToAdd, disconnect: relationToRemove },
            products_om: { connect: relationToAdd, disconnect: relationToRemove },
            products_mm: { connect: relationToAdd, disconnect: relationToRemove },
            products_mw: { connect: relationToAdd, disconnect: relationToRemove },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_ow: { connect: relationToAdd, disconnect: relationToRemove },
              compo_products_mw: { connect: relationToAdd, disconnect: relationToRemove },
            },
          },
          populateShop
        );

        let res;
        res = await getRelations('default.compo', 'compo_products_mw', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([{ documentId: docid3 }, { documentId: docid2 }]);

        res = await getRelations('default.compo', 'compo_products_ow', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_mm', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }, { documentId: docid2 }]);

        res = await getRelations('api::shop.shop', 'products_mo', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_mw', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }, { documentId: docid2 }]);

        res = await getRelations('api::shop.shop', 'products_om', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }, { documentId: docid2 }]);

        res = await getRelations('api::shop.shop', 'products_oo', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_ow', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);
      });
      test('Adding docid3 & removing docid1, docid3 (should still add docid3)', async () => {
        const oneRelation = mapRelationsByMode(mode, [docid1], [id1]);
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_ow: { connect: oneRelation },
            products_oo: { connect: oneRelation },
            products_mo: { connect: oneRelation },
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_ow: { connect: oneRelation },
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToAdd = mapRelationsByMode(mode, [docid3], [id3]);
        const relationToRemove = mapRelationsByMode(mode, [docid1, docid3], [id1, id3]);

        const updatedShop = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_ow: { connect: relationToAdd, disconnect: relationToRemove },
            products_oo: { connect: relationToAdd, disconnect: relationToRemove },
            products_mo: { connect: relationToAdd, disconnect: relationToRemove },
            products_om: { connect: relationToAdd, disconnect: relationToRemove },
            products_mm: { connect: relationToAdd, disconnect: relationToRemove },
            products_mw: { connect: relationToAdd, disconnect: relationToRemove },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_ow: { connect: relationToAdd, disconnect: relationToRemove },
              compo_products_mw: { connect: relationToAdd, disconnect: relationToRemove },
            },
          },
          populateShop
        );

        let res;
        res = await getRelations('default.compo', 'compo_products_mw', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([{ documentId: docid3 }, { documentId: docid2 }]);

        res = await getRelations('default.compo', 'compo_products_ow', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_mm', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }, { documentId: docid2 }]);

        res = await getRelations('api::shop.shop', 'products_mo', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_mw', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }, { documentId: docid2 }]);

        res = await getRelations('api::shop.shop', 'products_om', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }, { documentId: docid2 }]);

        res = await getRelations('api::shop.shop', 'products_oo', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);

        res = await getRelations('api::shop.shop', 'products_ow', updatedShop.data.documentId);
        expect(res.results).toMatchObject([{ documentId: docid3 }]);
      });

      test('Change relation order from id1, id2, id3 to id3, id2, id1', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2, docid3], [id1, id2, id3]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToChange = mapRelationsByMode(
          mode,
          [docid3, docid2, docid1],
          [id3, id2, id1]
        );

        const updatedShop = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_om: { connect: relationToChange },
            products_mm: { connect: relationToChange },
            products_mw: { connect: relationToChange },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_mw: { connect: relationToChange },
            },
          },
          populateShop
        );

        let res;
        res = await getRelations('default.compo', 'compo_products_mw', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([
          { documentId: docid1 },
          { documentId: docid2 },
          { documentId: docid3 },
        ]);

        res = await getRelations('api::shop.shop', 'products_mm', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid1 },
          { documentId: docid2 },
          { documentId: docid3 },
        ]);

        res = await getRelations('api::shop.shop', 'products_mw', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid1 },
          { documentId: docid2 },
          { documentId: docid3 },
        ]);

        res = await getRelations('api::shop.shop', 'products_om', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid1 },
          { documentId: docid2 },
          { documentId: docid3 },
        ]);
      });

      test('Change relation order by putting id2 at the end', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2, docid3], [id1, id2, id3]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToChange = mapRelationsByMode(mode, [docid2], [id2]);

        const updatedShop = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_om: { connect: relationToChange },
            products_mm: { connect: relationToChange },
            products_mw: { connect: relationToChange },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_mw: { connect: relationToChange },
            },
          },
          populateShop
        );

        let res;
        res = await getRelations('default.compo', 'compo_products_mw', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([
          { documentId: docid2 },
          { documentId: docid3 },
          { documentId: docid1 },
        ]);

        res = await getRelations('api::shop.shop', 'products_mm', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid2 },
          { documentId: docid3 },
          { documentId: docid1 },
        ]);

        res = await getRelations('api::shop.shop', 'products_mw', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid2 },
          { documentId: docid3 },
          { documentId: docid1 },
        ]);

        res = await getRelations('api::shop.shop', 'products_om', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid2 },
          { documentId: docid3 },
          { documentId: docid1 },
        ]);
      });

      test('Change relation order by putting docid2, docid1 at the end', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2, docid3], [id1, id2, id3]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToChange = mapRelationsByMode(mode, [docid2, docid1], [id2, id1]);

        const updatedShop = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_om: { connect: relationToChange },
            products_mm: { connect: relationToChange },
            products_mw: { connect: relationToChange },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_mw: { connect: relationToChange },
            },
          },
          populateShop
        );

        let res;
        res = await getRelations('default.compo', 'compo_products_mw', updatedShop.data.myCompo.id);
        expect(res.results).toMatchObject([
          { documentId: docid1 },
          { documentId: docid2 },
          { documentId: docid3 },
        ]);

        res = await getRelations('api::shop.shop', 'products_mm', updatedShop.data.documentId);

        expect(res.results).toMatchObject([
          { documentId: docid1 },
          { documentId: docid2 },
          { documentId: docid3 },
        ]);

        res = await getRelations('api::shop.shop', 'products_mw', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid1 },
          { documentId: docid2 },
          { documentId: docid3 },
        ]);

        res = await getRelations('api::shop.shop', 'products_om', updatedShop.data.documentId);
        expect(res.results).toMatchObject([
          { documentId: docid1 },
          { documentId: docid2 },
          { documentId: docid3 },
        ]);
      });
    });
  });

  // exclude docId because reordering only works with objects
  describe.each(testCases.filter(([, mode]) => mode !== 'docId'))(
    'Reorder an entity relations - %s',
    (name, mode) => {
      test('Reorder single relation', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2, docid3], [id1, id2, id3]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToChange =
          mode === 'idObject'
            ? [{ id: id1, position: { before: id3 } }]
            : [{ documentId: docid1, position: { before: docid3 } }];

        const updatedEntry = await updateEntry('shop', createdShop.data.documentId, {
          name: 'Cazotte Shop',
          products_om: { connect: relationToChange },
          products_mm: { connect: relationToChange },
          products_mw: { connect: relationToChange },
          myCompo: {
            id: createdShop.data.myCompo.id,
            compo_products_mw: { connect: relationToChange },
          },
        });

        const expectedRelations =
          mode === 'idObject'
            ? [{ id: id2 }, { id: id1 }, { id: id3 }]
            : [{ documentId: docid2 }, { documentId: docid1 }, { documentId: docid3 }];

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        expect(updatedShop.myCompo.compo_products_mw).toMatchObject(expectedRelations);
        expect(updatedShop.products_mm).toMatchObject(expectedRelations);
        expect(updatedShop.products_mw).toMatchObject(expectedRelations);
        expect(updatedShop.products_om).toMatchObject(expectedRelations);
      });

      test('Reorder multiple relations', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2, docid3], [id1, id2, id3]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToChange =
          mode === 'idObject'
            ? [
                { id: id1, position: { end: true } },
                { id: id3, position: { start: true } },
                { id: id2, position: { after: id1 } },
              ]
            : [
                { documentId: docid1, position: { end: true } },
                { documentId: docid3, position: { start: true } },
                { documentId: docid2, position: { after: docid1 } },
              ];

        const updatedEntry = await updateEntry('shop', createdShop.data.documentId, {
          name: 'Cazotte Shop',
          products_om: { connect: relationToChange },
          products_mm: { connect: relationToChange },
          products_mw: { connect: relationToChange },
          myCompo: {
            id: createdShop.data.myCompo.id,
            compo_products_mw: { connect: relationToChange },
          },
        });

        const expectedRelations =
          mode === 'idObject'
            ? [{ id: id3 }, { id: id1 }, { id: id2 }]
            : [{ documentId: docid3 }, { documentId: docid1 }, { documentId: docid2 }];

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        expect(updatedShop.myCompo.compo_products_mw).toMatchObject(expectedRelations);
        expect(updatedShop.products_mm).toMatchObject(expectedRelations);
        expect(updatedShop.products_mw).toMatchObject(expectedRelations);
        expect(updatedShop.products_om).toMatchObject(expectedRelations);
      });

      test('Reorder a relation before one that is disconnected in the same call', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2, docid3], [id1, id2, id3]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        // Move id2 before id1, and remove id1 in the same request.
        // id1 is both the disconnect target and the position reference for the
        // connect item, so it must not crash and id2 should end up where id1 was.
        const relationToChange =
          mode === 'idObject'
            ? [{ id: id2, position: { before: id1 } }]
            : [{ documentId: docid2, position: { before: docid1 } }];
        const relationToRemove = mode === 'idObject' ? [{ id: id1 }] : [{ documentId: docid1 }];

        const updatedEntry = await updateEntry('shop', createdShop.data.documentId, {
          name: 'Cazotte Shop',
          products_om: { connect: relationToChange, disconnect: relationToRemove },
          products_mm: { connect: relationToChange, disconnect: relationToRemove },
          products_mw: { connect: relationToChange, disconnect: relationToRemove },
          myCompo: {
            id: createdShop.data.myCompo.id,
            compo_products_mw: { connect: relationToChange, disconnect: relationToRemove },
          },
        });

        const expectedRelations =
          mode === 'idObject'
            ? [{ id: id2 }, { id: id3 }]
            : [{ documentId: docid2 }, { documentId: docid3 }];

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        expect(updatedShop.myCompo.compo_products_mw).toMatchObject(expectedRelations);
        expect(updatedShop.products_mm).toMatchObject(expectedRelations);
        expect(updatedShop.products_mw).toMatchObject(expectedRelations);
        expect(updatedShop.products_om).toMatchObject(expectedRelations);
      });

      test('Rejects strict reorder before a non-related id even if it is also disconnected', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

        const createdShop = await createEntry('shop', {
          name: 'Cazotte Shop',
          products_mw: { connect: manyRelations },
        });

        const relationToChange =
          mode === 'idObject'
            ? [{ id: id1, position: { before: id3 } }]
            : [{ documentId: docid1, position: { before: docid3 } }];
        const relationToRemove = mode === 'idObject' ? [{ id: id3 }] : [{ documentId: docid3 }];

        const updatedEntry = await updateEntry('shop', createdShop.data.documentId, {
          name: 'Cazotte Shop',
          products_mw: { connect: relationToChange, disconnect: relationToRemove },
        });

        expect(updatedEntry.error).toBeDefined();
        expect(updatedEntry.error.status).toBe(400);
      });

      test('Preserves order for multiple connects around a disconnected relation', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2, docid3], [id1, id2, id3]);

        const createdShop = await createEntry('shop', {
          name: 'Cazotte Shop',
          products_mw: { connect: manyRelations },
        });

        const relationToChange =
          mode === 'idObject'
            ? [
                { id: id4, position: { before: id2 } },
                { id: id5, position: { after: id2 } },
              ]
            : [
                { documentId: docid4, position: { before: docid2 } },
                { documentId: docid5, position: { after: docid2 } },
              ];
        const relationToRemove = mode === 'idObject' ? [{ id: id2 }] : [{ documentId: docid2 }];

        const updatedEntry = await updateEntry('shop', createdShop.data.documentId, {
          name: 'Cazotte Shop',
          products_mw: { connect: relationToChange, disconnect: relationToRemove },
        });

        const expectedRelations =
          mode === 'idObject'
            ? [{ id: id1 }, { id: id4 }, { id: id5 }, { id: id3 }]
            : [
                { documentId: docid1 },
                { documentId: docid4 },
                { documentId: docid5 },
                { documentId: docid3 },
              ];

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        expect(updatedShop.products_mw).toMatchObject(expectedRelations);
      });

      test('Does not delete a relation that is reconnected with position metadata', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2, docid3], [id1, id2, id3]);

        const createdShop = await createEntry('shop', {
          name: 'Cazotte Shop',
          products_mw: { connect: manyRelations },
        });

        const relationToChange =
          mode === 'idObject'
            ? [{ id: id2, position: { end: true } }]
            : [{ documentId: docid2, position: { end: true } }];
        const relationToRemove = mode === 'idObject' ? [{ id: id2 }] : [{ documentId: docid2 }];

        const updatedEntry = await updateEntry('shop', createdShop.data.documentId, {
          name: 'Cazotte Shop',
          products_mw: { connect: relationToChange, disconnect: relationToRemove },
        });

        const expectedRelations =
          mode === 'idObject'
            ? [{ id: id1 }, { id: id3 }, { id: id2 }]
            : [{ documentId: docid1 }, { documentId: docid3 }, { documentId: docid2 }];

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        expect(updatedShop.products_mw).toMatchObject(expectedRelations);
      });

      test('Invalid reorder with non-strict mode should not give an error', async () => {
        const manyRelations = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: manyRelations },
            products_mm: { connect: manyRelations },
            products_mw: { connect: manyRelations },
            myCompo: {
              compo_products_mw: { connect: manyRelations },
            },
          },
          ['myCompo']
        );

        const relationToChange =
          mode === 'idObject'
            ? [{ id: id1, position: { before: id3 } }] // id3 does not exist in these relations
            : [{ documentId: docid1, position: { before: docid3 } }]; // docid3 does not exist in these relations

        const updatedEntry = await updateEntry('shop', createdShop.data.documentId, {
          name: 'Cazotte Shop',
          products_om: { options: { strict: false }, connect: relationToChange },
          products_mm: { options: { strict: false }, connect: relationToChange },
          products_mw: { options: { strict: false }, connect: relationToChange },
          myCompo: {
            id: createdShop.data.myCompo.id,
            compo_products_mw: { options: { strict: false }, connect: relationToChange },
          },
        });

        const expectedRelations =
          mode === 'idObject'
            ? [{ id: id2 }, { id: id1 }]
            : [{ documentId: docid2 }, { documentId: docid1 }];

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        expect(updatedShop.myCompo.compo_products_mw).toMatchObject(expectedRelations);
        expect(updatedShop.products_mm).toMatchObject(expectedRelations);
        expect(updatedShop.products_mw).toMatchObject(expectedRelations);
        expect(updatedShop.products_om).toMatchObject(expectedRelations);
      });
    }
  );

  // Reordering only works with objects, same as the block above.
  describe.each(testCases.filter(([, mode]) => mode !== 'docId'))(
    'Connect a new relation and reorder it in the same save - %s',
    (_name, mode) => {
      test('Connects a new relation and positions it among existing ones', async () => {
        const existing = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: existing },
            products_mm: { connect: existing },
            products_mw: { connect: existing },
            myCompo: {
              compo_products_mw: { connect: existing },
            },
          },
          ['myCompo']
        );

        const connect =
          mode === 'idObject'
            ? [
                { id: id3, position: { before: id2 } },
                { id: id1, position: { start: true } },
              ]
            : [
                { documentId: docid3, position: { before: docid2 } },
                { documentId: docid1, position: { start: true } },
              ];

        const updatedEntry = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_om: { connect },
            products_mm: { connect },
            products_mw: { connect },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_mw: { connect },
            },
          },
          populateShop
        );

        expect(updatedEntry.error).toBeUndefined();
        expect(updatedEntry.data).toBeDefined();

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        const expected = [{ documentId: docid1 }, { documentId: docid3 }, { documentId: docid2 }];
        expect(updatedShop.products_om).toMatchObject(expected);
        expect(updatedShop.products_mm).toMatchObject(expected);
        expect(updatedShop.products_mw).toMatchObject(expected);
        expect(updatedShop.myCompo.compo_products_mw).toMatchObject(expected);
      });

      test('Connects a new relation at the start of the list', async () => {
        const existing = mapRelationsByMode(mode, [docid1, docid2], [id1, id2]);

        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_om: { connect: existing },
            products_mm: { connect: existing },
            products_mw: { connect: existing },
            myCompo: {
              compo_products_mw: { connect: existing },
            },
          },
          ['myCompo']
        );

        const connect =
          mode === 'idObject'
            ? [{ id: id3, position: { start: true } }]
            : [{ documentId: docid3, position: { start: true } }];

        const updatedEntry = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_om: { connect },
            products_mm: { connect },
            products_mw: { connect },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_mw: { connect },
            },
          },
          populateShop
        );

        expect(updatedEntry.error).toBeUndefined();
        expect(updatedEntry.data).toBeDefined();

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        const expected = [{ documentId: docid3 }, { documentId: docid1 }, { documentId: docid2 }];
        expect(updatedShop.products_om).toMatchObject(expected);
        expect(updatedShop.products_mm).toMatchObject(expected);
        expect(updatedShop.products_mw).toMatchObject(expected);
        expect(updatedShop.myCompo.compo_products_mw).toMatchObject(expected);
      });
    }
  );

  describe('Disconnect entity relations', () => {
    describe.each(testCases)('ids being %s', (name, mode) => {
      test('Remove all relations docid1, docid2, docid3', async () => {
        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_ow: { connect: [docid1] },
            products_oo: { connect: [docid1] },
            products_mo: { connect: [docid1] },
            products_om: { connect: [docid1, docid2, docid3] },
            products_mm: { connect: [docid1, docid2, docid3] },
            products_mw: { connect: [docid1, docid2, docid3] },
            myCompo: {
              compo_products_ow: { connect: [docid1] },
              compo_products_mw: { connect: [docid1, docid2, docid3] },
            },
          },
          ['myCompo']
        );

        const relationsToDisconnectOne = mapRelationsByMode(mode, [docid1], [id1]);
        const relationsToDisconnectMany = mapRelationsByMode(
          mode,
          [docid3, docid2, docid1],
          [id3, id2, id1]
        );

        const updatedEntry = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_ow: { disconnect: relationsToDisconnectOne },
            products_oo: { disconnect: relationsToDisconnectOne },
            products_mo: { disconnect: relationsToDisconnectOne },
            products_om: { disconnect: relationsToDisconnectMany },
            products_mm: { disconnect: relationsToDisconnectMany },
            products_mw: { disconnect: relationsToDisconnectMany },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_ow: { disconnect: relationsToDisconnectOne },
              compo_products_mw: { disconnect: relationsToDisconnectMany },
            },
          },
          populateShop
        );

        const updatedShop = await queryDb<PopulatedShop>(ctx.server, 'api::shop.shop', 'findOne', {
          where: { id: updatedEntry.data.id },
          populate: populateShop,
        });

        expect(updatedShop.myCompo.compo_products_mw).toMatchObject([]);
        expect(updatedShop.myCompo.compo_products_ow).toBe(null);
        expect(updatedShop.products_mm).toMatchObject([]);
        expect(updatedShop.products_mo).toBe(null);
        expect(updatedShop.products_mw).toMatchObject([]);
        expect(updatedShop.products_om).toMatchObject([]);
        expect(updatedShop.products_oo).toBe(null);
        expect(updatedShop.products_ow).toBe(null);
      });

      // TODO v6: direct docId does not throw an error but it should; it would be a breaking change to alter it now
      test("Handles relations that don't exist", async () => {
        const createdShop = await createEntry(
          'shop',
          {
            name: 'Cazotte Shop',
            products_ow: { connect: [docid1] },
            products_oo: { connect: [docid1] },
            products_mo: { connect: [docid1] },
            products_om: { connect: [docid1] },
            products_mm: { connect: [docid1] },
            products_mw: { connect: [docid1] },
            myCompo: {
              compo_products_ow: { connect: [docid1] },
              compo_products_mw: { connect: [docid1] },
            },
          },
          ['myCompo']
        );

        // TODO: rewrite this in a loop to test each attribute individually
        const relationsToDisconnectByMode: Record<string, unknown[]> = {
          docIdObject: [{ documentId: docid3 }, { documentId: docid2 }, { documentId: 9999 }],
          idObject: [{ id: id3 }, { id: id2 }, { id: 9999 }],
          docId: [docid3, docid2, 9999],
        };
        const relationsToDisconnectMany = relationsToDisconnectByMode[mode];

        const updatedEntry = await updateEntry(
          'shop',
          createdShop.data.documentId,
          {
            name: 'Cazotte Shop',
            products_ow: { disconnect: relationsToDisconnectMany },
            products_oo: { disconnect: relationsToDisconnectMany },
            products_mo: { disconnect: relationsToDisconnectMany },
            products_om: { disconnect: relationsToDisconnectMany },
            products_mm: { disconnect: relationsToDisconnectMany },
            products_mw: { disconnect: relationsToDisconnectMany },
            myCompo: {
              id: createdShop.data.myCompo.id,
              compo_products_ow: { disconnect: relationsToDisconnectMany },
              compo_products_mw: { disconnect: relationsToDisconnectMany },
            },
          },
          populateShop
        );

        if (mode === 'docIdObject') {
          expect(updatedEntry.error).toBeDefined();
          expect(updatedEntry.error.status).toBe(400);
        } else if (mode === 'docId' || mode === 'idObject') {
          const updatedShop = await queryDb<PopulatedShop>(
            ctx.server,
            'api::shop.shop',
            'findOne',
            {
              where: { id: updatedEntry.data.id },
              populate: populateShop,
            }
          );

          expect(updatedShop.myCompo.compo_products_mw).toMatchObject([{ id: id1 }]);
          expect(updatedShop.myCompo.compo_products_ow).toMatchObject({ id: id1 });
          expect(updatedShop.products_mm).toMatchObject([{ id: id1 }]);
          expect(updatedShop.products_mo).toMatchObject({ id: id1 });
          expect(updatedShop.products_mw).toMatchObject([{ id: id1 }]);
          expect(updatedShop.products_om).toMatchObject([{ id: id1 }]);
          expect(updatedShop.products_oo).toMatchObject({ id: id1 });
          expect(updatedShop.products_ow).toMatchObject({ id: id1 });
        } else {
          throw new Error(`Implement test for mode ${mode}`);
        }
      });
    });
  });

  describe('Clone entity with relations', () => {
    test('Auto cloning entity with relations should fail', async () => {
      const createdShop = await createEntry(
        'shop',
        {
          name: 'Cazotte Shop',
          products_ow: { connect: [docid1] },
          products_oo: { connect: [docid1] },
          products_mo: { connect: [docid1] },
          products_om: { connect: [docid1] },
          products_mm: { connect: [docid1] },
          products_mw: { connect: [docid1] },
          myCompo: {
            compo_products_ow: { connect: [docid1] },
            compo_products_mw: { connect: [docid1] },
          },
        },
        ['myCompo']
      );

      // Clone with empty data
      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/api::shop.shop/auto-clone/${createdShop.data.documentId}`,
        body: {},
      });

      expect(res.statusCode).toBe(400);
    });
  });
});
