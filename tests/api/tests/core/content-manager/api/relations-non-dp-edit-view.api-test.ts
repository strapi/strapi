/**
 * Re-saving a parent entry that has a "relates to one" field pointing at
 * a Draft & Publish content type must not drop the related entry from
 * the Edit View. The List View and the REST API used to keep showing it
 * while the Edit View went blank, so we exercise that endpoint directly.
 */
import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const productUid: UID.ContentType = 'api::product.product';
const shopUid: UID.ContentType = 'api::shop.shop';

const productModel = {
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
  draftAndPublish: true,
  attributes: {
    name: {
      type: 'string',
    },
    // The other sides the old builder (Content-Type Builder) added for the shop's targetAttributes
    shop: {
      type: 'relation',
      relation: 'oneToOne',
      target: shopUid,
      mappedBy: 'products_oo',
    },
    shops_mo: {
      type: 'relation',
      relation: 'oneToMany',
      target: shopUid,
      mappedBy: 'products_mo',
    },
  },
};

const shopModel = {
  displayName: 'Shop',
  singularName: 'shop',
  pluralName: 'shops',
  draftAndPublish: false,
  attributes: {
    name: {
      type: 'string',
    },
    products_ow: {
      type: 'relation',
      relation: 'oneToOne',
      target: productUid,
    },
    products_oo: {
      type: 'relation',
      relation: 'oneToOne',
      target: productUid,
      inversedBy: 'shop',
    },
    products_mo: {
      type: 'relation',
      relation: 'manyToOne',
      target: productUid,
      inversedBy: 'shops_mo',
    },
  },
};

const populateShop = ['products_ow', 'products_oo', 'products_mo'];

describe('non-DP source with xToOne relation to DP target', () => {
  let rq: Rq;
  let productDocumentId: Data.DocumentID;

  const getShopFromEditView = async (documentId: Data.DocumentID) =>
    rq({
      method: 'GET',
      url: `/content-manager/collection-types/${shopUid}/${documentId}`,
      qs: { populate: populateShop, status: 'draft' },
    });

  const updateShop = async (documentId: Data.DocumentID, data: Record<string, unknown>) =>
    rq({
      method: 'PUT',
      url: `/content-manager/collection-types/${shopUid}/${documentId}`,
      body: data,
    });

  const createShop = async (data: Record<string, unknown>) =>
    rq({
      method: 'POST',
      url: `/content-manager/collection-types/${shopUid}`,
      body: data,
    });

  const createProduct = async (data: Record<string, unknown>) =>
    rq({
      method: 'POST',
      url: `/content-manager/collection-types/${productUid}`,
      body: data,
    });

  const publishProduct = async (documentId: Data.DocumentID) =>
    rq({
      method: 'POST',
      url: `/content-manager/collection-types/${productUid}/${documentId}/actions/publish`,
    });

  beforeAll(async () => {
    const ctx = await setupApp({
      name: 'cm-api-relations-non-dp-edit-view',
      scaffold(app) {
        scaffoldContentType(app, productModel);
        scaffoldContentType(app, shopModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const { body: product } = await createProduct({ name: 'Vehicle' });
    productDocumentId = product.data.documentId;
    const publishRes = await publishProduct(productDocumentId);
    // The old test read nothing of this publish: the relations must target a published product
    expect(publishRes.statusCode).toBe(200);
  });

  afterAll(stopAllServers);

  test.each([['products_ow'], ['products_oo'], ['products_mo']])(
    '%s remains visible in the Edit View after a PUT that re-sets the same relation',
    async (relationField) => {
      const { body: created } = await createShop({
        name: `Shop-${relationField}`,
        [relationField]: { documentId: productDocumentId },
      });

      const createdShopDocId = created.data.documentId;

      const { body: afterCreate } = await getShopFromEditView(createdShopDocId);
      // Edit View shows a count for "relates to one" fields. Stays at 1
      // after create; previously dropped to 0 after the update below.
      expect(afterCreate.data[relationField]).toMatchObject({ count: 1 });

      const updateRes = await updateShop(createdShopDocId, {
        name: `Shop-${relationField}-updated`,
        [relationField]: { documentId: productDocumentId },
      });
      // The old test read nothing of this PUT: a failed one leaves the count at 1 too
      expect(updateRes.statusCode).toBe(200);

      const { body: afterUpdate } = await getShopFromEditView(createdShopDocId);
      expect(afterUpdate.data[relationField]).toMatchObject({ count: 1 });
    }
  );
});
