import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 *
 * When opening a relation-field dropdown in the Content Manager, the same
 * target document must not appear twice (once as "Modified" and once as
 * "Published").
 */
const UID_PRODUCT: UID.ContentType = 'api::product.product';
const UID_SHOP: UID.ContentType = 'api::shop.shop';
const UID_TAG: UID.ContentType = 'api::tag.tag';

// The relations endpoints' answer, as the checks read it
interface RelationsBody {
  results: Array<{ documentId: Data.DocumentID; status?: string }>;
  pagination: { total: number };
}

const productModel = {
  attributes: {
    name: {
      type: 'string',
    },
  },
  draftAndPublish: true,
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
    products_mw: {
      type: 'relation',
      relation: 'oneToMany',
      target: UID_PRODUCT,
    },
    tags_mm: {
      type: 'relation',
      relation: 'manyToMany',
      target: UID_TAG,
      inversedBy: 'shops',
    },
  },
  draftAndPublish: true,
  displayName: 'Shop',
  singularName: 'shop',
  pluralName: 'shops',
  description: '',
};

const tagModel = {
  attributes: {
    name: {
      type: 'string',
    },
    // The other side the old builder (Content-Type Builder) added for the shop's targetAttribute
    shops: {
      type: 'relation',
      relation: 'manyToMany',
      target: UID_SHOP,
      mappedBy: 'tags_mm',
    },
  },
  draftAndPublish: false,
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
  description: '',
};

describe('CM API - Relations findAvailable status labels', () => {
  let rq: Rq;

  // Product documentIds for each seeded state
  let draftOnlyDocId: Data.DocumentID;
  let publishedCleanDocId: Data.DocumentID;
  let modifiedDocId: Data.DocumentID;

  let shopDocId: Data.DocumentID;

  const createProduct = async (name: string) => {
    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_PRODUCT}`,
      body: { name },
    });

    expect(res.statusCode).toBe(201);
    return res.body.data;
  };

  const publishProduct = async (documentId: Data.DocumentID) => {
    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_PRODUCT}/${documentId}/actions/publish`,
    });

    expect(res.statusCode).toBe(200);
    return res.body.data;
  };

  const updateProduct = async (documentId: Data.DocumentID, name: string) => {
    const res = await rq({
      method: 'PUT',
      url: `/content-manager/collection-types/${UID_PRODUCT}/${documentId}`,
      body: { name },
    });

    expect(res.statusCode).toBe(200);
    return res.body.data;
  };

  const findAvailable = async (
    id: Data.DocumentID,
    query: Record<string, unknown> = {},
    field = 'products_mw'
  ): Promise<RelationsBody> => {
    const res = await rq({
      method: 'GET',
      url: `/content-manager/relations/${UID_SHOP}/${field}`,
      qs: { id, pageSize: 50, ...query },
    });

    expect(res.statusCode).toBe(200);
    return res.body;
  };

  const findExisting = async (
    id: Data.DocumentID,
    query: Record<string, unknown> = {},
    field = 'tags_mm'
  ): Promise<RelationsBody> => {
    const res = await rq({
      method: 'GET',
      url: `/content-manager/relations/${UID_SHOP}/${id}/${field}`,
      qs: { pageSize: 50, ...query },
    });

    expect(res.statusCode).toBe(200);
    return res.body;
  };

  const expectNoDuplicatesAndCorrectBadges = (body: RelationsBody) => {
    const documentIds = body.results.map((r) => r.documentId);
    const uniqueDocumentIds = Array.from(new Set(documentIds));

    expect(documentIds).toHaveLength(uniqueDocumentIds.length);
    expect(body.pagination.total).toBe(uniqueDocumentIds.length);

    const byDocId = new Map(body.results.map((r) => [r.documentId, r]));
    expect(byDocId.get(draftOnlyDocId)?.status).toBe('draft');
    expect(byDocId.get(publishedCleanDocId)?.status).toBe('published');
    expect(byDocId.get(modifiedDocId)?.status).toBe('modified');
  };

  beforeAll(async () => {
    const ctx = await setupApp({
      name: 'cm-api-relations-available-status',
      scaffold(app) {
        [productModel, tagModel, shopModel].forEach((model) => scaffoldContentType(app, model));
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    // draftOnly — never published → effective status "draft"
    const draftOnly = await createProduct('draftOnly');
    draftOnlyDocId = draftOnly.documentId;

    // publishedClean — created and published, never touched again → "published"
    const publishedClean = await createProduct('publishedClean');
    publishedCleanDocId = publishedClean.documentId;
    await publishProduct(publishedCleanDocId);

    // modified — created, published, then updated so the draft row is newer
    // than the published row → effective status "modified"
    const modified = await createProduct('modified-v1');
    modifiedDocId = modified.documentId;
    await publishProduct(modifiedDocId);
    // Ensure the draft row's updatedAt strictly exceeds the published row's
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    await updateProduct(modifiedDocId, 'modified-v2');

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_SHOP}`,
      body: { name: 'MainShop' },
    });

    expect(res.statusCode).toBe(201);
    shopDocId = res.body.data.documentId;
  });

  afterAll(stopAllServers);

  test('default (no status param) — no duplicates, correct status badges', async () => {
    const body = await findAvailable(shopDocId);
    expectNoDuplicatesAndCorrectBadges(body);
  });

  test('status=draft — no duplicates, correct status badges', async () => {
    const body = await findAvailable(shopDocId, { status: 'draft' });
    expectNoDuplicatesAndCorrectBadges(body);
  });

  test('draft can re-add a many-to-many relation still present on the published version', async () => {
    const tagRes = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_TAG}`,
      body: { name: 'PageTag' },
    });
    expect(tagRes.statusCode).toBe(201);
    const tagDocumentId = tagRes.body.data.documentId;

    const shopRes = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_SHOP}`,
      body: { name: 'TaggedShop', tags_mm: [tagDocumentId] },
    });
    expect(shopRes.statusCode).toBe(201);
    const taggedShopDocId = shopRes.body.data.documentId;

    const publishRes = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_SHOP}/${taggedShopDocId}/actions/publish`,
    });
    expect(publishRes.statusCode).toBe(200);

    const availableWhileConnected = await findAvailable(
      taggedShopDocId,
      { status: 'draft' },
      'tags_mm'
    );
    expect(availableWhileConnected.results.map((r) => r.documentId)).not.toContain(tagDocumentId);

    const disconnectRes = await rq({
      method: 'PUT',
      url: `/content-manager/collection-types/${UID_SHOP}/${taggedShopDocId}`,
      qs: { status: 'draft' },
      body: { tags_mm: { disconnect: [tagDocumentId] } },
    });
    expect(disconnectRes.statusCode).toBe(200);

    const existingDraft = await findExisting(taggedShopDocId, { status: 'draft' });
    expect(existingDraft.results.map((r) => r.documentId)).not.toContain(tagDocumentId);

    const existingPublished = await findExisting(taggedShopDocId, { status: 'published' });
    expect(existingPublished.results.map((r) => r.documentId)).toContain(tagDocumentId);

    const availableDraft = await findAvailable(taggedShopDocId, { status: 'draft' }, 'tags_mm');
    expect(availableDraft.results.map((r) => r.documentId)).toContain(tagDocumentId);

    const availablePublished = await findAvailable(
      taggedShopDocId,
      { status: 'published' },
      'tags_mm'
    );
    expect(availablePublished.results.map((r) => r.documentId)).not.toContain(tagDocumentId);
  });
});
