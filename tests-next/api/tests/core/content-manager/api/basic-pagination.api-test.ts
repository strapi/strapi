import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const product = {
  attributes: {
    name: {
      type: 'string',
      required: true,
    },
  },
  config: {
    attributes: {
      hiddenAttribute: {
        hidden: true,
      },
    },
  },
  draftAndPublish: true,
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
  description: '',
};

/** Isolated type for GH #26030 (many rows, identical created_at); keeps product tests on 5 rows. */
const paginationTieUid: UID.ContentType = 'api::paginationtie.paginationtie';
const paginationTie = {
  attributes: {
    name: {
      type: 'string',
      required: true,
    },
  },
  displayName: 'PaginationTie',
  singularName: 'paginationtie',
  pluralName: 'paginationties',
  description: '',
};

const createProduct = async (product: { name: string }) => {
  const res = await rq({
    method: 'POST',
    url: '/content-manager/collection-types/api::product.product',
    body: product,
  });

  return { data: res.body.data, status: res.statusCode };
};

const getProducts = async ({ page, pageSize }: { page?: number; pageSize?: number }) => {
  const res = await rq({
    method: 'GET',
    url: `/content-manager/collection-types/api::product.product`,
    qs: {
      page,
      pageSize,
    },
  });

  return { products: res.body.results, pagination: res.body.pagination, status: res.statusCode };
};

describe('CM API - Pagination', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-basic-pagination',
      scaffold(app) {
        scaffoldContentType(app, product);
        scaffoldContentType(app, paginationTie);
        scaffoldServerScript(app, path.join(__dirname, 'server/basic-pagination.js'));
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    // Default pagination orders by id. Concurrent creates commit in any order
    // on Postgres and MySQL, so create in sequence to keep name order stable.
    for (const name of ['Product 1', 'Product 2', 'Product 3', 'Product 4', 'Product 5']) {
      await createProduct({ name });
    }

    const tieCount = 100;
    await queryDb(ctx.server, paginationTieUid, 'createMany', {
      data: Array.from({ length: tieCount }, (_, i) => ({ name: `row-${i}` })),
    });
    expect(
      await runInServer(ctx.server, 'basic-pagination', 'setCreatedAt', {
        uid: paginationTieUid,
        createdAt: '2020-01-01 00:00:00.000',
      })
    ).toBe(tieCount);
  });

  afterAll(stopAllServers);

  test('Default pagination', async () => {
    const { products, pagination, status } = await getProducts({});

    expect(status).toBe(200);
    expect(pagination.page).toBe(1);
    expect(pagination.pageSize).toBe(10);
    expect(pagination.total).toBe(5);
    expect(products).toHaveLength(5);
  });

  test('Custom pagination', async () => {
    // Get first page
    const { products, pagination, status } = await getProducts({ page: 1, pageSize: 3 });

    expect(status).toBe(200);
    expect(pagination.page).toBe(1);
    expect(pagination.pageSize).toBe(3);
    expect(pagination.total).toBe(5);
    expect(products).toHaveLength(3);
    // Products should be Product 1, Product 2, Product 3
    expect(products).toMatchObject([
      { name: 'Product 1' },
      { name: 'Product 2' },
      { name: 'Product 3' },
    ]);
  });

  test('Custom pagination - second page', async () => {
    // Get second page
    const { products, pagination, status } = await getProducts({ page: 2, pageSize: 3 });

    expect(status).toBe(200);
    expect(pagination.page).toBe(2);
    expect(pagination.pageSize).toBe(3);
    expect(pagination.total).toBe(5);
    expect(products).toHaveLength(2);
    // Products should be Product 4, Product 5
    expect(products).toMatchObject([{ name: 'Product 4' }, { name: 'Product 5' }]);
  });

  // GH #26030: without a deterministic ORDER BY (e.g. MySQL), pages could repeat rows; SQL fix is covered in @strapi/database unit tests.
  test('pagination across many documents does not repeat documentIds (no sort)', async () => {
    const pageSize = 10;
    const seen = new Set();
    let page = 1;
    let totalFromMeta = null;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const res = await rq({
        method: 'GET',
        url: `/content-manager/collection-types/${paginationTieUid}`,
        qs: { page, pageSize },
      });

      expect(res.statusCode).toBe(200);
      const { results, pagination } = res.body;

      if (totalFromMeta === null) {
        totalFromMeta = pagination.total;
      }

      for (const doc of results) {
        expect(seen.has(doc.documentId)).toBe(false);
        seen.add(doc.documentId);
      }

      if (page >= pagination.pageCount) {
        break;
      }
      page += 1;
    }

    expect(seen.size).toBe(totalFromMeta);
  });
});
