import type { Core } from '@strapi/types';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest, createContentAPIRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

const edition = process.env.STRAPI_DISABLE_EE === 'true' ? 'CE' : 'EE';

const productUID = 'api::product.product';
const categoryUID = 'api::category.category';

const productModel = {
  draftAndPublish: true,
  pluginOptions: {},
  singularName: 'product',
  pluralName: 'products',
  displayName: 'Product',
  kind: 'collectionType',
  attributes: { name: { type: 'string' } },
};

const categoryModel = {
  draftAndPublish: true,
  pluginOptions: {},
  singularName: 'category',
  pluralName: 'categories',
  displayName: 'Category',
  kind: 'collectionType',
  attributes: { name: { type: 'string' } },
};

// Raw database keys (`where`, `select`, `orderBy`, `offset`, `groupBy`) are not part of the query
// API: the sanitizers drop them, so they can't narrow or reshape a result (an oracle on any column
// or relation).
describe('Raw database query keys are ignored', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let rq: any;
  let rqContent: any;
  let utils: any;

  const createEntry = async (uid: string, data: Record<string, unknown>) => {
    const { body } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${uid}`,
      body: data,
    });

    return body.data;
  };

  const actionsOf = async (releaseId: number, qs: Record<string, unknown> = {}) => {
    const res = await rq({
      method: 'GET',
      url: `/content-releases/${releaseId}/actions`,
      qs: { pageSize: 100, ...qs },
    });
    expect(res.statusCode).toBe(200);

    return res.body.data;
  };

  beforeAll(async () => {
    await builder.addContentTypes([productModel, categoryModel]).build();
    strapi = await createStrapiInstance();
    rq = await createAuthRequest({ strapi });
    rqContent = createContentAPIRequest({ strapi });
    utils = createUtils(strapi);
  });

  afterAll(async () => {
    await strapi.destroy();
    await builder.cleanup();
  });

  // Content releases is an Enterprise feature: the admin case only runs with a license
  const testOnEE = edition === 'EE' ? test : test.skip;

  testOnEE('Admin release actions: a raw `where` does not filter the actions', async () => {
    const release = (
      await rq({
        method: 'POST',
        url: '/content-releases/',
        body: { name: `Raw keys ${Math.random().toString(36)}`, scheduledAt: null },
      })
    ).body.data;

    try {
      const product = await createEntry(productUID, { name: 'Product' });
      const category = await createEntry(categoryUID, { name: 'Category' });

      for (const [contentType, entry] of [
        [productUID, product],
        [categoryUID, category],
      ] as const) {
        const res = await rq({
          method: 'POST',
          url: `/content-releases/${release.id}/actions`,
          body: { entryDocumentId: entry.documentId, contentType, type: 'publish' },
        });
        expect(res.statusCode).toBe(201);
      }

      const unfiltered = await actionsOf(release.id);
      expect(Object.keys(unfiltered).sort()).toEqual(['Category', 'Product']);

      // Control: the supported `filters` key does narrow the list
      const filtered = await actionsOf(release.id, {
        filters: { contentType: { $eq: productUID } },
      });
      expect(Object.keys(filtered)).toEqual(['Product']);

      // Raw keys are dropped: the list is the unfiltered one
      for (const qs of [
        { where: { contentType: { $eq: productUID } } },
        { where: { contentType: { $eq: 'api::does-not-exist.does-not-exist' } } },
        { where: { entryDocumentId: { $eq: product.documentId } } },
        { where: { release: { name: { $startsWith: 'no-such-release' } } } },
        { select: ['id'] },
      ]) {
        expect(await actionsOf(release.id, qs)).toEqual(unfiltered);
      }
    } finally {
      await rq({ method: 'DELETE', url: `/content-releases/${release.id}` });
    }
  });

  test('Admin users: raw `where` and `groupBy` do not narrow the list', async () => {
    const role = await utils.createRole({
      name: `raw-keys-${Math.random().toString(36).slice(2)}`,
    });
    const users = [];

    try {
      for (const [firstname, lastname] of [
        ['rawkeys1', 'Shared'],
        ['rawkeys2', 'Shared'],
        ['rawkeys3', 'Other'],
      ]) {
        users.push(
          await utils.createUser({
            firstname,
            lastname,
            email: `${firstname}.${Math.random().toString(36).slice(2)}@test.com`,
            password: 'Test1234',
            roles: [role.id],
          })
        );
      }

      const list = async (qs: Record<string, unknown> = {}) => {
        const res = await rq({ method: 'GET', url: '/admin/users', qs: { pageSize: 100, ...qs } });
        expect(res.statusCode).toBe(200);

        return res.body.data.results.map((user: any) => user.id).sort();
      };

      const all = await list();
      expect(all.length).toBeGreaterThanOrEqual(4);

      // Control: the supported `filters` key does narrow the list
      expect(await list({ filters: { firstname: { $eq: 'rawkeys1' } } })).toHaveLength(1);

      for (const qs of [{ where: { firstname: { $eq: 'rawkeys1' } } }, { groupBy: ['lastname'] }]) {
        expect(await list(qs)).toEqual(all);
      }
    } finally {
      await utils.deleteUsersById(users.map((user) => user.id));
      await utils.deleteRolesById([role.id]);
    }
  });

  test('Content API: a raw `where` does not filter the entries', async () => {
    await createEntry(categoryUID, { name: 'Raw keys A' });
    await createEntry(categoryUID, { name: 'Raw keys B' });

    const ids = (res: any) => res.body.data.map((entry: any) => entry.documentId).sort();
    const list = (qs: Record<string, unknown> = {}) =>
      rqContent({ method: 'GET', url: '/categories', qs: { status: 'draft', ...qs } });

    const all = await list();
    expect(all.statusCode).toBe(200);
    expect(all.body.data.length).toBeGreaterThanOrEqual(2);

    // Control: the supported `filters` key does narrow the list
    const filtered = await list({ filters: { name: { $eq: 'Raw keys A' } } });
    expect(filtered.body.data).toHaveLength(1);

    const withRawWhere = await list({ where: { name: { $eq: 'Raw keys A' } } });
    // Either the key is rejected by query validation or it is dropped: it never narrows the list
    if (withRawWhere.statusCode === 200) {
      expect(ids(withRawWhere)).toEqual(ids(all));
    } else {
      expect(withRawWhere.statusCode).toBe(400);
    }
  });
});
