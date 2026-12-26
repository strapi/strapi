// Test an API with all the possible filed types and simple filtering (no deep filtering, no relations)
import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type TestApp } from '../../../../helpers';
import {
  createFixtures,
  sanitizeFixtures,
  scaffoldFixtures,
  type Fixture,
} from '../../utils/fixtures';
import { asRq, type Rq } from '../../utils/rq';

const PRODUCT_UID: UID.ContentType = 'api::product.product';

let ctx: TestApp;
let rq: Rq;
const data: { product: Fixture[] } = { product: [] };

const getProductAPI = async (pagination: Record<string, unknown>) => {
  return rq({
    method: 'GET',
    url: '/products',
    qs: { pagination },
  });
};

const getConfig = (configPath: string) =>
  runInServer<number>(ctx.server, 'pagination', 'getConfig', { path: configPath });

const setConfig = (configPath: string, value: number) =>
  runInServer(ctx.server, 'pagination', 'setConfig', { path: configPath, value });

const product: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    description: {
      type: 'text',
    },
    price: {
      type: 'float',
    },
  },
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
  description: '',
};

const productFixtures = [
  {
    name: 'Product 1',
    description: 'Product description',
    price: 10.99,
  },
  {
    name: 'Product 2',
    description: 'Product description 2',
    price: 28.31,
  },
  {
    name: 'Product 3',
    description: 'Product description 3',
    price: 12.99,
  },
  {
    name: 'Product 4',
    description: 'Product description 4',
    price: 10.99,
  },
];

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-pagination-pagination',
    scaffold(app) {
      scaffoldFixtures(app);
      scaffoldServerScript(app, path.join(__dirname, 'server/pagination.js'));
      scaffoldContentType(app, product);
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  const products = await createFixtures(ctx.server, PRODUCT_UID, productFixtures);

  rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

  Object.assign(data, { product: await sanitizeFixtures(ctx.server, PRODUCT_UID, products) });
});

afterAll(stopAllServers);

describe('Pagination API', () => {
  describe('Paginate entities', () => {
    describe('Use page & pageSize', () => {
      test('First page', async () => {
        const { body } = await getProductAPI({ page: 1, pageSize: 2 });

        expect(body.meta.pagination).toEqual({ page: 1, pageSize: 2, pageCount: 2, total: 4 });
        expect(body.data).toEqual(data.product.slice(0, 2));
      });

      test('Second page', async () => {
        const { body } = await getProductAPI({ page: 2, pageSize: 2 });

        expect(body.meta.pagination).toEqual({ page: 2, pageSize: 2, pageCount: 2, total: 4 });
        expect(body.data).toEqual(data.product.slice(2, 4));
      });

      test('Without count', async () => {
        const { body } = await getProductAPI({ page: 1, pageSize: 2, withCount: false });

        expect(body.meta.pagination).not.toHaveProperty('pageCount');
        expect(body.meta.pagination).not.toHaveProperty('total');
        expect(body.data).toEqual(data.product.slice(0, 2));
      });
    });

    describe('Use configured page defaults', () => {
      let defaultLimit: number;
      let maxLimit: number;

      beforeEach(async () => {
        defaultLimit = await getConfig('api.rest.defaultLimit');
        maxLimit = await getConfig('api.rest.maxLimit');
      });

      afterEach(async () => {
        await setConfig('api.rest.defaultLimit', defaultLimit);
        await setConfig('api.rest.maxLimit', maxLimit);
      });

      test('uses defaultLimit when pageSize is omitted', async () => {
        await setConfig('api.rest.defaultLimit', 2);
        await setConfig('api.rest.maxLimit', -1);

        const { body } = await getProductAPI({ page: 2 });

        expect(body.meta.pagination).toEqual({ page: 2, pageSize: 2, pageCount: 2, total: 4 });
        expect(body.data).toEqual(data.product.slice(2, 4));
      });

      test('uses the capped defaultLimit to calculate the page offset', async () => {
        await setConfig('api.rest.defaultLimit', 3);
        await setConfig('api.rest.maxLimit', 2);

        const { body } = await getProductAPI({ page: 2 });

        expect(body.meta.pagination).toEqual({ page: 2, pageSize: 2, pageCount: 2, total: 4 });
        expect(body.data).toEqual(data.product.slice(2, 4));
      });
    });

    describe('Use start & limit', () => {
      test('First page', async () => {
        const { body } = await getProductAPI({ start: 0, limit: 2 });

        expect(body.meta.pagination).toEqual({ start: 0, limit: 2, total: 4 });
        expect(body.data).toEqual(data.product.slice(0, 2));
      });
      test('Second page', async () => {
        const { body } = await getProductAPI({ start: 2, limit: 2 });

        expect(body.meta.pagination).toEqual({ start: 2, limit: 2, total: 4 });
        expect(body.data).toEqual(data.product.slice(2, 4));
      });
      test('Without count', async () => {
        const { body } = await getProductAPI({ start: 0, limit: 2, withCount: false });

        expect(body.meta.pagination).not.toHaveProperty('pageCount');
        expect(body.meta.pagination).not.toHaveProperty('total');
        expect(body.data).toEqual(data.product.slice(0, 2));
      });

      describe('With limit -1', () => {
        let maxLimit: number;

        beforeEach(async () => {
          maxLimit = await getConfig('api.rest.maxLimit');
        });

        afterEach(async () => {
          await setConfig('api.rest.maxLimit', maxLimit);
        });

        test('Returns every entry when no maxLimit is set', async () => {
          await setConfig('api.rest.maxLimit', -1);

          const { body } = await getProductAPI({ start: 0, limit: -1 });

          expect(body.meta.pagination).toEqual({ start: 0, limit: -1, total: 4 });
          expect(body.data).toEqual(data.product);
        });

        test('Uses maxLimit as the limit', async () => {
          await setConfig('api.rest.maxLimit', 3);

          const { body } = await getProductAPI({ start: 0, limit: -1 });

          expect(body.meta.pagination).toEqual({ start: 0, limit: 3, total: 4 });
          expect(body.data).toEqual(data.product.slice(0, 3));
        });
      });
    });
  });
});
