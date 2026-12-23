import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../../../helpers';
import { createFixtures, scaffoldFixtures, type Fixture } from '../../utils/fixtures';
import { asRq, type Rq } from '../../utils/rq';

let ctx: TestApp;
let rq: Rq;
let data: Fixture[];

const productFixtures = [
  {
    name: 'foo',
    description: 'first product',
  },
  {
    name: 'bar',
    description: 'second product',
  },
];

const product: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    description: { type: 'text' },
  },
  displayName: 'product',
  singularName: 'product',
  pluralName: 'products',
};

const productUid: UID.ContentType = 'api::product.product';

describe('Validate Body', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'api-validate-validate-body',
      scaffold(app) {
        scaffoldFixtures(app);
        scaffoldContentType(app, product);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    data = await createFixtures(ctx.server, productUid, productFixtures);

    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
  });

  afterAll(stopAllServers);

  describe('Create', () => {
    test('Cannot specify the ID during entity creation', async () => {
      const createPayload = { data: { documentId: -1, name: 'baz', description: 'third product' } };

      const response = await rq.post('/products', { body: createPayload });

      expect(response.statusCode).toBe(400);
    });
  });

  describe('Update', () => {
    test('ID cannot be updated, but allowed fields can', async () => {
      const target = data[0];

      const updatePayload = { data: { documentId: -1, name: 'baz' } };

      const response = await rq.put(`/products/${target.documentId}`, {
        body: updatePayload,
      });

      expect(response.statusCode).toBe(400);
    });
  });
});
