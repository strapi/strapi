import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../helpers';
import { createFixtures, sanitizeFixtures, scaffoldFixtures, type Fixture } from './utils/fixtures';
import { asRq, type Rq } from './utils/rq';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type ModelName = 'product' | 'category' | 'country';

let ctx: TestApp;
let rq: Rq;

const fixtures = {
  product: [
    {
      name: 'Bamboo Desk',
      categories: ['Home'],
      comp: { countries: ['France'] },
      publishedAt: null,
    },
    {
      name: 'Computer',
      categories: ['Home', 'Tech'],
      comp: { countries: ['France', 'Italy', 'Spain'] },
      publishedAt: new Date(),
    },
    {
      name: 'Burger Drone',
      categories: ['Tech', 'Food'],
      comp: { countries: ['Italy', 'Spain'] },
      publishedAt: new Date(),
    },
  ],
  category: [
    { name: 'Home', publishedAt: null },
    { name: 'Food', publishedAt: new Date() },
    { name: 'Tech', publishedAt: new Date() },
  ],
  country: [
    { name: 'France', publishedAt: new Date() },
    { name: 'Italy', publishedAt: null },
    { name: 'Spain', publishedAt: new Date() },
  ],
};

const data: Record<ModelName, Fixture[]> = { product: [], category: [], country: [] };

const contentTypes: Record<ModelName, ContentTypeDefinition> = {
  product: {
    attributes: {
      name: {
        type: 'string',
      },
      categories: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::category.category',
      },
      comp: {
        component: 'default.comp',
        type: 'component',
        required: true,
      },
    },
    draftAndPublish: true,
    displayName: 'Product',
    singularName: 'product',
    pluralName: 'products',
  },
  country: {
    attributes: {
      name: {
        type: 'string',
      },
    },
    draftAndPublish: true,
    displayName: 'Country',
    singularName: 'country',
    pluralName: 'countries',
  },
  category: {
    attributes: {
      name: {
        type: 'string',
      },
    },
    draftAndPublish: true,
    displayName: 'Category',
    singularName: 'category',
    pluralName: 'categories',
  },
};

const components: Record<'comp', ComponentDefinition> = {
  comp: {
    uid: 'default.comp',
    displayName: 'comp',
    attributes: {
      countries: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::country.country',
      },
    },
  },
};

const uidOf = (modelName: ModelName): UID.ContentType => `api::${modelName}.${modelName}`;

const filterBy = (name: ModelName, { mode = 'live' } = {}) => {
  return fixtures[name].filter((item) => {
    if (['live', 'default'].includes(mode)) {
      return item.publishedAt instanceof Date;
    }
    return true;
  });
};

const lengthFor = (name: ModelName, { mode = 'live' } = {}) => {
  return filterBy(name, { mode }).length;
};

const getQueryFromMode = (mode: string) => {
  if (['live', 'preview'].includes(mode)) {
    return `?publicationState=${mode}`;
  }

  return '';
};

describe('Publication State', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'publication-state',
      scaffold(app) {
        scaffoldFixtures(app);
        scaffoldContentType(app, contentTypes.country);
        scaffoldComponent(app, components.comp);
        scaffoldContentType(app, contentTypes.category);
        scaffoldContentType(app, contentTypes.product);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    const country = await createFixtures(ctx.server, uidOf('country'), fixtures.country);
    const category = await createFixtures(ctx.server, uidOf('category'), fixtures.category);
    const product = await createFixtures(
      ctx.server,
      uidOf('product'),
      fixtures.product.map((item) => ({
        name: item.name,
        categories: item.categories.map((name) => category.find((cat) => cat.name === name)?.id),
        comp: {
          countries: item.comp.countries.map(
            (name) => country.find((entry) => entry.name === name)?.id
          ),
        },
        publishedAt: item.publishedAt,
      }))
    );

    data.country = await sanitizeFixtures(ctx.server, uidOf('country'), country);
    data.category = await sanitizeFixtures(ctx.server, uidOf('category'), category);
    data.product = await sanitizeFixtures(ctx.server, uidOf('product'), product);
  });

  afterAll(stopAllServers);

  describe.each(['default', 'live', 'preview'])('Mode: "%s"', (mode) => {
    describe.each<ModelName>(['country', 'category', 'product'])('For %s', (modelName) => {
      const baseUrl = `/${contentTypes[modelName].pluralName}`;
      const query = getQueryFromMode(mode);

      // TODO V5: Test new status param
      test.skipIf(mode !== 'default')('Can get entries', async () => {
        const res = await rq({ method: 'GET', url: `${baseUrl}${query}` });

        expect(res.body.data).toHaveLength(lengthFor(modelName, { mode }));

        expect(res.body.meta.pagination.total).toBe(lengthFor(modelName, { mode }));
      });
    });
  });

  // TODO V5: Test new status param
  describe.skip('Advanced checks', () => {
    describe('Nested level of relations (live mode)', () => {
      let products: Fixture[];

      beforeEach(async () => {
        const res = await rq({
          method: 'GET',
          url: `/${contentTypes.product.pluralName}?publicationState=live`,
          qs: {
            populate: ['categories', 'comp.countries'],
          },
        });

        products = res.body.data;
      });

      test('Payload integrity', () => {
        expect(products).toHaveLength(lengthFor('product'));
      });

      test('Root level', () => {
        products.forEach((product) => {
          expect(product.attributes.publishedAt).toMatch(ISO_DATE);
        });
      });

      test('First level (categories) to be published only', () => {
        products.forEach(({ attributes }) => {
          const categories: Fixture[] = attributes.categories.data;

          categories.forEach((category) => {
            expect(category.attributes.publishedAt).toMatch(ISO_DATE);
          });
        });
      });

      test('Second level through component (countries) to be published only', () => {
        products.forEach(({ attributes }) => {
          const countries: Fixture[] = attributes.comp.countries.data;

          countries.forEach((country) => {
            expect(country.attributes.publishedAt).toMatch(ISO_DATE);
          });
        });
      });
    });
  });
});
