import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  seed,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../helpers';
import { asRq, type Rq } from '../content-manager/utils/rq';

const productUID: UID.ContentType = 'api::product.product';
const categoryUID: UID.ContentType = 'api::category.category';

const productModel: ContentTypeDefinition = {
  draftAndPublish: true,
  pluginOptions: {},
  singularName: 'product',
  pluralName: 'products',
  displayName: 'Product',
  kind: 'collectionType',
  attributes: { name: { type: 'string' } },
};

const categoryModel: ContentTypeDefinition = {
  draftAndPublish: true,
  pluginOptions: {},
  singularName: 'category',
  pluralName: 'categories',
  displayName: 'Category',
  kind: 'collectionType',
  attributes: { name: { type: 'string' } },
};

let ctx: TestApp;
let rq: Rq;
let rqContent: Client;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'release-actions-raw-query-keys',
    scaffold(app) {
      scaffoldContentType(app, productModel);
      scaffoldContentType(app, categoryModel);
    },
    seed: {
      adminUsers: [SUPER_ADMIN],
      apiTokens: [{ name: 'raw-query-keys', type: 'full-access' }],
    },
  });

  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  rqContent = createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
});

afterAll(stopAllServers);

const createEntry = async (uid: UID.ContentType, data: Record<string, unknown>) => {
  const { body } = await rq({
    method: 'POST',
    url: `/content-manager/collection-types/${uid}`,
    body: data,
  });

  return body.data;
};

// Raw database keys (`where`, `select`, `orderBy`, `offset`, `groupBy`) are not part of the query
// API: the sanitizers drop them, so they can't narrow or reshape a result.
describe('Raw database query keys are ignored', () => {
  const actionsOf = async (releaseId: number, qs: Record<string, unknown> = {}) => {
    const res = await rq({
      method: 'GET',
      url: `/content-releases/${releaseId}/actions`,
      qs: { pageSize: 100, ...qs },
    });
    expect(res.statusCode).toBe(200);

    return res.body.data;
  };

  // Content releases is an Enterprise feature: the admin case only runs with a license
  describeIfFeature(
    'cms-content-releases',
    () => ctx?.server,
    'Admin release actions',
    () => {
      test('Admin release actions: a raw `where` does not filter the actions', async () => {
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
    }
  );

  test('Admin users: raw `where` and `groupBy` do not narrow the list', async () => {
    const suffix = Math.random().toString(36).slice(2);
    const roleCode = `raw-keys-${suffix}`;
    const seeded = await seed(ctx.server, {
      adminRoles: [{ name: roleCode, code: roleCode }],
      adminUsers: [
        ['rawkeys1', 'Shared'],
        ['rawkeys2', 'Shared'],
        ['rawkeys3', 'Other'],
      ].map(([firstname, lastname]) => ({
        firstname,
        lastname,
        email: `${firstname}.${suffix}@test.com`,
        password: 'Test1234',
        roles: [roleCode],
      })),
    });

    try {
      const list = async (qs: Record<string, unknown> = {}) => {
        const res = await rq({ method: 'GET', url: '/admin/users', qs: { pageSize: 100, ...qs } });
        expect(res.statusCode).toBe(200);

        return res.body.data.results.map((user: { id: number }) => user.id).sort();
      };

      const all = await list();
      expect(all.length).toBeGreaterThanOrEqual(4);

      // Control: the supported `filters` key does narrow the list
      expect(await list({ filters: { firstname: { $eq: 'rawkeys1' } } })).toHaveLength(1);

      for (const qs of [{ where: { firstname: { $eq: 'rawkeys1' } } }, { groupBy: ['lastname'] }]) {
        expect(await list(qs)).toEqual(all);
      }
    } finally {
      await rq({
        method: 'POST',
        url: '/admin/users/batch-delete',
        body: { ids: seeded.adminUsers.map(({ id }) => id) },
      });
      await rq({
        method: 'POST',
        url: '/admin/roles/batch-delete',
        body: { ids: seeded.adminRoles.map(({ id }) => id) },
      });
    }
  });

  test('Content API: a raw `where` does not filter the entries', async () => {
    await createEntry(categoryUID, { name: 'Raw keys A' });
    await createEntry(categoryUID, { name: 'Raw keys B' });

    const ids = (res: { body: any }) =>
      res.body.data.map((entry: { documentId: string }) => entry.documentId).sort();
    const list = (qs: Record<string, unknown> = {}) =>
      rqContent.get('/categories', { query: { status: 'draft', ...qs } });

    const all = await list();
    expect(all.status).toBe(200);
    expect(all.body.data.length).toBeGreaterThanOrEqual(2);

    // Control: the supported `filters` key does narrow the list
    const filtered = await list({ filters: { name: { $eq: 'Raw keys A' } } });
    expect(filtered.body.data).toHaveLength(1);

    const withRawWhere = await list({ where: { name: { $eq: 'Raw keys A' } } });
    // Either the key is rejected by query validation or it is dropped: it never narrows the list
    if (withRawWhere.status === 200) {
      expect(ids(withRawWhere)).toEqual(ids(all));
    } else {
      expect(withRawWhere.status).toBe(400);
    }
  });
});
