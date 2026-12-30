import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

type Entry = { documentId: Data.DocumentID; [key: string]: unknown };

const omit = (object: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));
const pick = (object: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(object).filter(([name]) => keys.includes(name)));
const isISODate = (value: unknown) =>
  typeof value === 'string' &&
  /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z/.test(value) &&
  new Date(value).toISOString() === value;

let ctx: TestApp;
let rq: Rq;
const data: { products: Entry[] } = {
  products: [],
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

const productWithDP = {
  attributes: {
    name: {
      type: 'string',
      required: true,
    },
    description: {
      type: 'text',
      minLength: 3,
      maxLength: 30,
    },
  },
  draftAndPublish: true,
  displayName: 'product-with-dp',
  singularName: 'product-with-dp',
  pluralName: 'product-with-dps',
  description: '',
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-basic-dp',
    scaffold(app) {
      scaffoldComponent(app, { uid: 'default.compo', ...compo });
      scaffoldContentType(app, productWithDP);
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
});

afterAll(stopAllServers);

describe('Core API - Basic', () => {
  test('Create a product', async () => {
    const product = {
      name: 'Product 1',
      description: 'Product description',
    };

    const { statusCode, body } = await rq({
      method: 'POST',
      url: '/product-with-dps',
      body: {
        data: product,
      },
    });

    expect(statusCode).toBe(201);
    expect(body.data).toMatchObject({
      id: expect.anything(),
      ...product,
    });

    expect(body.data.publishedAt).toSatisfy(isISODate);

    data.products.push(body.data);
  });

  test('Create a product + can overwrite publishedAt', async () => {
    const product = {
      name: 'Product 2',
      description: 'Product description',
      publishedAt: '2020-08-20T10:27:55.000Z',
    };

    const { statusCode, body } = await rq({
      method: 'POST',
      url: '/product-with-dps',
      body: {
        data: product,
      },
    });

    expect(statusCode).toBe(201);
    expect(body.data).toMatchObject({
      documentId: expect.anything(),
      ...omit(product, 'publishedAt'),
    });

    expect(body.data.publishedAt).toSatisfy(isISODate);

    data.products.push(body.data);
  });

  test('Read products', async () => {
    const { statusCode, body } = await rq({
      method: 'GET',
      url: '/product-with-dps',
    });

    expect(statusCode).toBe(200);

    expect(body.data).toHaveLength(2);
    expect(body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          documentId: expect.anything(),
          name: 'Product 1',
          description: 'Product description',
        }),
      ])
    );

    body.data.forEach((p: Entry) => {
      expect(p.publishedAt).toSatisfy(isISODate);
    });
  });

  test('Update product', async () => {
    const product = {
      name: 'Product 1 updated',
      description: 'Updated Product description',
    };

    const { statusCode, body } = await rq({
      method: 'PUT',
      url: `/product-with-dps/${data.products[0].documentId}`,
      body: {
        data: product,
      },
    });

    expect(statusCode).toBe(200);
    expect(body.data).toMatchObject({
      documentId: data.products[0].documentId,
      ...product,
    });

    expect(body.data.publishedAt).toSatisfy(isISODate);

    data.products[0] = body.data;
  });

  test('Update product + can overwrite publishedAt', async () => {
    const product = {
      name: 'Product 1 updated',
      description: 'Updated Product description',
      publishedAt: '2020-08-27T09:50:50.000Z',
    };

    const { statusCode, body } = await rq({
      method: 'PUT',
      url: `/product-with-dps/${data.products[0].documentId}`,
      body: {
        data: product,
      },
    });

    expect(statusCode).toBe(200);

    expect(body.data).toMatchObject({
      documentId: data.products[0].documentId,
      ...pick(data.products[0], ['name', 'description']),
    });

    expect(body.data.publishedAt).toSatisfy(isISODate);
    data.products[0] = body.data;
  });

  // TODO V5: Decide response of delete
  test.skip('Delete product', async () => {
    const { statusCode, body } = await rq({
      method: 'DELETE',
      url: `/product-with-dps/${data.products[0].documentId}`,
    });

    expect(statusCode).toBe(200);
    expect(body.data).toMatchObject(data.products[0]);
    expect(body.data.documentId).toEqual(data.products[0].documentId);
    expect(body.data.publishedAt).toSatisfy(isISODate);
    data.products.shift();
  });

  describe('validators', () => {
    test('Cannot create a product - minLength', async () => {
      const product = {
        name: 'Product 1',
        description: '',
      };

      const res = await rq({
        method: 'POST',
        url: '/product-with-dps',
        body: {
          data: product,
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          message: 'description must be at least 3 characters',
          name: 'ValidationError',
          details: {
            errors: [
              {
                path: ['description'],
                message: 'description must be at least 3 characters',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });

    test('Cannot create a product - required', async () => {
      const product = {
        description: 'Product description',
      };
      const res = await rq({
        method: 'POST',
        url: '/product-with-dps',
        body: {
          data: product,
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 400,
          name: 'ValidationError',
          message: 'name must be a `string` type, but the final value was: `null`.',
          details: {
            errors: [
              {
                path: ['name'],
                message: 'name must be a `string` type, but the final value was: `null`.',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });

    test('Cannot create a product - maxLength', async () => {
      const product = {
        name: 'Product 1',
        description: "I'm a product description that is very long. At least thirty characters.",
      };
      const res = await rq({
        method: 'POST',
        url: '/product-with-dps',
        body: {
          data: product,
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          message: 'description must be at most 30 characters',
          name: 'ValidationError',
          details: {
            errors: [
              {
                path: ['description'],
                message: 'description must be at most 30 characters',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });
  });
});
