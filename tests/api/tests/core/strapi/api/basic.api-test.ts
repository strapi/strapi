import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

type Entry = { documentId: Data.DocumentID; [key: string]: unknown };

let ctx: TestApp;
let rq: Rq;
const data: { product: Entry[] } = {
  product: [],
};

const product = {
  attributes: {
    name: {
      type: 'string',
    },
    description: {
      type: 'text',
    },
  },
  displayName: 'product',
  singularName: 'product',
  pluralName: 'products',
  description: '',
};

const compo = {
  displayName: 'compo',
  attributes: {
    name: {
      type: 'string',
      required: true,
    },
    description: {
      type: 'text',
      minLength: 3,
      maxLength: 10,
    },
  },
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-basic',
    scaffold(app) {
      scaffoldComponent(app, { uid: 'default.compo', ...compo });
      scaffoldContentType(app, product);
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
});

afterAll(stopAllServers);

describe('Core API - Basic', () => {
  test('Create product', async () => {
    const product = {
      name: 'Product 1',
      description: 'Product description',
    };
    const res = await rq({
      method: 'POST',
      url: '/products',
      body: {
        data: product,
      },
    });

    const { statusCode, body } = res;

    expect(statusCode).toBe(201);
    expect(body).toMatchObject({
      data: {
        id: expect.anything(),
        ...product,
      },
    });
    expect(body.data.publishedAt).toBeDefined();

    data.product.push(body.data);
  });

  test('Read product', async () => {
    const res = await rq({
      method: 'GET',
      url: '/products',
    });

    const { statusCode, body } = res;

    expect(statusCode).toBe(200);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data).toHaveLength(1);
    expect(body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: expect.anything(),
          name: 'Product 1',
          description: 'Product description',
        }),
      ])
    );

    body.data.forEach((p: Entry) => {
      expect(p.publishedAt).toBeDefined();
    });
  });

  test('Update product', async () => {
    const product = {
      name: 'Product 1 updated',
      description: 'Updated Product description',
    };
    const res = await rq({
      method: 'PUT',
      url: `/products/${data.product[0].documentId}`,
      body: {
        data: product,
      },
    });

    const { statusCode, body } = res;

    expect(statusCode).toBe(200);
    expect(body.data).toMatchObject(product);

    expect(body.data.documentId).toEqual(data.product[0].documentId);
    expect(body.data.publishedAt).toBeDefined();

    data.product[0] = res.body.data;
  });

  // TODO V5: Decide response of delete
  test.skip('Delete product', async () => {
    const res = await rq({
      method: 'DELETE',
      url: `/products/${data.product[0].documentId}`,
    });

    const { statusCode, body } = res;

    expect(statusCode).toBe(200);
    expect(body.data).toMatchObject(data.product[0]);
    expect(body.data.documentId).toEqual(data.product[0].documentId);
    expect(body.data.publishedAt).toBeDefined();
    data.product.shift();
  });
});
