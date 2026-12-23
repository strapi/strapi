// Database lifecycles are what this file tests: the subscriber runs in the server (server/before-delete.js).
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../../helpers';
import {
  createFixtures,
  sanitizeFixtures,
  scaffoldFixtures,
  type Fixture,
} from '../utils/fixtures';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
const data: { productsWithCompo: Fixture[] } = {
  productsWithCompo: [],
};

const PRODUCT_UID: UID.ContentType = 'api::product-with-compo.product-with-compo';

const compo = {
  uid: 'default.compo',
  displayName: 'compo',
  attributes: {
    name: {
      type: 'string',
    },
  },
};

const productWithCompo = {
  attributes: {
    compo: {
      component: 'default.compo',
      type: 'component',
    },
  },
  displayName: 'product-with-compo',
  singularName: 'product-with-compo',
  pluralName: 'product-with-compos',
  description: '',
};

const productWithCompoFixtures = [
  {
    // will have id=1
    compo: {
      name: 'compo-1',
    },
  },
];

describe('Lifecycle - beforeDelete', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'lifecycles-before-delete',
      scaffold(app) {
        scaffoldFixtures(app);
        scaffoldServerScript(app, path.join(__dirname, 'server/before-delete.js'));
        scaffoldComponent(app, compo);
        scaffoldContentType(app, productWithCompo);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    const fixtures = await createFixtures(ctx.server, PRODUCT_UID, productWithCompoFixtures);
    data.productsWithCompo = await sanitizeFixtures(ctx.server, PRODUCT_UID, fixtures);
  });

  afterAll(stopAllServers);

  test('Component data should be available', async () => {
    expect.assertions(5);

    await runInServer(ctx.server, 'before-delete', 'subscribe');

    const res = await rq({
      method: 'DELETE',
      url: `/product-with-compos/${data.productsWithCompo[0].documentId}`,
    });

    expect(res.statusCode).toBe(204);

    const { calls, entity } = await runInServer<{ calls: number; entity: Fixture }>(
      ctx.server,
      'before-delete',
      'seen'
    );

    expect(calls).toBe(1);
    expect(entity).toBeDefined();
    expect(entity.compo).not.toBeNull();
    expect(entity.compo.name).toBe('compo-1');
  });
});
