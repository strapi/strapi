import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
const data: { productsWithCompo: Array<{ documentId: Data.DocumentID }> } = {
  productsWithCompo: [],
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
      minLength: 4,
      maxLength: 30,
    },
  },
};

const productWithCompo = {
  attributes: {
    name: {
      type: 'string',
    },
    description: {
      type: 'text',
    },
    compo: {
      component: 'default.compo',
      type: 'component',
      required: true,
    },
  },
  displayName: 'product with compo',
  singularName: 'product-with-compo',
  pluralName: 'product-with-compos',
  description: '',
};

describe('CM API - Basic + compo', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-basic-compo',
      scaffold(app) {
        scaffoldComponent(app, { uid: 'default.compo', ...compo });
        scaffoldContentType(app, productWithCompo);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('Create product with compo', async () => {
    const product = {
      name: 'Product 1',
      description: 'Product description',
      compo: {
        name: 'compo name',
        description: 'short',
      },
    };
    const res = await rq({
      method: 'POST',
      url: '/content-manager/collection-types/api::product-with-compo.product-with-compo',
      body: product,
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject(product);
    expect(res.body.data.publishedAt).toBeDefined();
    data.productsWithCompo.push(res.body.data);
  });

  test('Read product with compo', async () => {
    const res = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/api::product-with-compo.product-with-compo/${data.productsWithCompo[0].documentId}`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject(data.productsWithCompo[0]);
    expect(res.body.data.publishedAt).toBeDefined();
  });

  test('Update product with compo', async () => {
    const product = {
      name: 'Product 1 updated',
      description: 'Updated Product description',
      compo: {
        name: 'compo name updated',
        description: 'update',
      },
    };
    const res = await rq({
      method: 'PUT',
      url: `/content-manager/collection-types/api::product-with-compo.product-with-compo/${data.productsWithCompo[0].documentId}`,
      body: product,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject(product);
    expect(res.body.data.documentId).toEqual(data.productsWithCompo[0].documentId);
    expect(res.body.data.publishedAt).toBeDefined();
    data.productsWithCompo[0] = res.body.data;
  });

  test('Delete product with compo', async () => {
    const res = await rq({
      method: 'DELETE',
      url: `/content-manager/collection-types/api::product-with-compo.product-with-compo/${data.productsWithCompo[0].documentId}`,
    });

    expect(res.statusCode).toBe(200);
    data.productsWithCompo.shift();
  });

  test('Clone product with compo', async () => {
    const product = {
      name: 'Product 1',
      description: 'Product description',
      compo: {
        name: 'compo name',
        description: 'short',
      },
    };
    const { body: createdProduct } = await rq({
      method: 'POST',
      url: '/content-manager/collection-types/api::product-with-compo.product-with-compo',
      body: product,
    });

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/api::product-with-compo.product-with-compo/clone/${createdProduct.data.documentId}`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject(product);
  });

  describe('validation', () => {
    test.skip('Cannot publish product with compo - compo required', async () => {
      const product = {
        name: 'Product 1',
        description: 'Product description',
      };

      const creationRes = await rq({
        method: 'POST',
        url: '/content-manager/collection-types/api::product-with-compo.product-with-compo',
        body: product,
      });

      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/api::product-with-compo.product-with-compo/${creationRes.body.documentId}/actions/publish`,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          message: 'compo must be a `object` type, but the final value was: `null`.',
          name: 'ValidationError',
          details: {
            errors: [
              {
                path: ['compo'],
                message: 'compo must be a `object` type, but the final value was: `null`.',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });

    test.skip('Cannot publish product with compo - minLength', async () => {
      const product = {
        name: 'Product 1',
        description: 'Product description',
        compo: {
          name: 'compo name',
          description: '',
        },
      };

      const creationRes = await rq({
        method: 'POST',
        url: '/content-manager/collection-types/api::product-with-compo.product-with-compo',
        body: product,
      });

      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/api::product-with-compo.product-with-compo/${creationRes.body.documentId}/actions/publish`,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          message: 'compo.description must be at least 4 characters',
          name: 'ValidationError',
          details: {
            errors: [
              {
                path: ['compo', 'description'],
                message: 'compo.description must be at least 4 characters',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });

    test('Cannot create product with compo - maxLength', async () => {
      const product = {
        name: 'Product 1',
        description: 'Product description',
        compo: {
          name: 'compo name',
          description: 'A very long description that exceed the min length.',
        },
      };

      const res = await rq({
        method: 'POST',
        url: '/content-manager/collection-types/api::product-with-compo.product-with-compo',
        body: product,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          message: 'compo.description must be at most 30 characters',
          name: 'ValidationError',
          details: {
            errors: [
              {
                path: ['compo', 'description'],
                message: 'compo.description must be at most 30 characters',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });

    test.skip('Cannot publish product with compo - required', async () => {
      const product = {
        name: 'Product 1',
        description: 'Product description',
        compo: {
          description: 'short',
        },
      };

      const creationRes = await rq({
        method: 'POST',
        url: '/content-manager/collection-types/api::product-with-compo.product-with-compo',
        body: product,
      });

      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/api::product-with-compo.product-with-compo/${creationRes.body.documentId}/actions/publish`,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          message: 'compo.name must be a `string` type, but the final value was: `null`.',
          name: 'ValidationError',
          details: {
            errors: [
              {
                path: ['compo', 'name'],
                message: 'compo.name must be a `string` type, but the final value was: `null`.',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });
  });
});
