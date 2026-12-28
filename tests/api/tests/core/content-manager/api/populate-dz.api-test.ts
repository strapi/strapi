import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
const data: {
  productsWithDz: Array<{ documentId: Data.DocumentID }>;
  categories: Array<{ documentId: Data.DocumentID }>;
} = {
  productsWithDz: [],
  categories: [],
};

const compo1 = {
  displayName: 'compo1',
  attributes: {
    title: {
      type: 'string',
    },
    category: {
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::category.category',
    },
  },
};

const compo2 = {
  displayName: 'compo2',
  attributes: {
    name: {
      type: 'string',
    },
    category: {
      // same field name as in compo1 but different type
      type: 'string',
    },
    category_diff: {
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::category.category',
    },
  },
};

const compoA = {
  displayName: 'compoA',
  attributes: {
    items: {
      type: 'component',
      repeatable: false,
      component: 'default.compo1',
    },
  },
};

const compoB = {
  displayName: 'compoB',
  attributes: {
    items: {
      type: 'component',
      repeatable: false,
      component: 'default.compo2',
    },
  },
};

const category = {
  attributes: {
    name: {
      type: 'string',
    },
  },
  displayName: 'Category',
  singularName: 'category',
  pluralName: 'categories',
  description: '',
};

const productWithDz = {
  attributes: {
    name: {
      type: 'string',
    },
    dz: {
      components: ['default.compo-a', 'default.compo-b'],
      type: 'dynamiczone',
      required: true,
    },
  },
  displayName: 'Product with dz',
  singularName: 'product-with-dz',
  pluralName: 'product-with-dzs',
  description: '',
};

describe('CM API - Populate dz', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-populate-dz',
      scaffold(app) {
        scaffoldContentType(app, category);
        scaffoldComponent(app, { uid: 'default.compo1', ...compo1 });
        scaffoldComponent(app, { uid: 'default.compo2', ...compo2 });
        scaffoldComponent(app, { uid: 'default.compo-a', ...compoA });
        scaffoldComponent(app, { uid: 'default.compo-b', ...compoB });
        scaffoldContentType(app, productWithDz);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('Populate works in dz even with same names in different components', async () => {
    const categoryRes = await rq({
      method: 'POST',
      url: '/content-manager/collection-types/api::category.category',
      body: { name: 'name' },
    });

    expect(categoryRes.status).toBe(201);

    data.categories.push(categoryRes.body.data);

    const productRes = await rq({
      method: 'POST',
      url: '/content-manager/collection-types/api::product-with-dz.product-with-dz',
      body: {
        name: 'name',
        dz: [
          {
            __component: 'default.compo-a',
            items: { id: 2, title: 'AAAA', category: data.categories[0].documentId },
          },
          {
            __component: 'default.compo-b',
            items: {
              id: 2,
              name: 'BBBB',
              category_diff: data.categories[0].documentId,
              category: 'smthg',
            },
          },
        ],
      },
    });

    expect(productRes.status).toBe(201);

    data.productsWithDz.push(productRes.body.data);

    expect(productRes.body.data).toMatchObject({
      name: 'name',
      dz: [
        {
          __component: 'default.compo-a',
          items: {
            title: 'AAAA',
          },
        },
        {
          __component: 'default.compo-b',
          items: {
            name: 'BBBB',
            category: 'smthg',
          },
        },
      ],
    });
  });
});
