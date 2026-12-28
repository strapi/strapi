import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const DOG_UID: UID.ContentType = 'api::dog.dog';
const CATEGORY_UID: UID.ContentType = 'api::category.category';

const localized = { i18n: { localized: true } };

const dogs = [
  {
    name: 'Pilou',
    description: 'A good girl',
    myCompo: { name: 'my compo' },
    myDz: [{ name: 'my compo', __component: 'default.simple' }],
    locale: 'en',
  },
];

const categories = [{ name: 'Labrador' }];

let ctx: TestApp;
let rq: Client;

const data: {
  dogs: Array<{ id: Data.ID; documentId: Data.DocumentID; locale?: string }>;
  categories: Array<{ id: Data.ID }>;
} = { dogs: [], categories: [] };

describe('i18n - Content API', () => {
  beforeAll(async () => {
    const { locale, ...dogData } = dogs[0];

    ctx = await setupApp({
      name: 'i18n-content-types',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: 'default.simple',
          collectionName: 'components_default_simples',
          displayName: 'simple',
          icon: 'ambulance',
          attributes: {
            name: { type: 'string', required: true },
            test: { type: 'string' },
          },
        });
        scaffoldContentType(app, {
          singularName: 'category',
          pluralName: 'categories',
          displayName: 'Category',
          pluginOptions: localized,
          attributes: {
            name: { type: 'string' },
            dogs: {
              type: 'relation',
              relation: 'manyToMany',
              target: DOG_UID,
              mappedBy: 'categories',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'dog',
          displayName: 'Dog',
          pluginOptions: localized,
          attributes: {
            name: { type: 'string', pluginOptions: localized },
            description: { type: 'string' },
            categories: {
              type: 'relation',
              relation: 'manyToMany',
              target: CATEGORY_UID,
              inversedBy: 'dogs',
            },
            myCompo: { type: 'component', repeatable: false, component: 'default.simple' },
            myDz: { type: 'dynamiczone', components: ['default.simple'] },
          },
        });
      },
      seed: {
        locales: [{ code: 'fr', name: 'French (fr)' }],
        adminUsers: [SUPER_ADMIN],
        entries: [
          { uid: DOG_UID, data: dogData, locale },
          ...categories.map((category) => ({ uid: CATEGORY_UID, data: category })),
        ],
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);

    data.dogs = ctx.seeded.entries.filter((entry) => entry.uid === DOG_UID);
    data.categories = ctx.seeded.entries.filter((entry) => entry.uid === CATEGORY_UID);

    // Create a new locale of the same document
    const { name: _name, ...partialDog } = dogData;
    const res = await rq.put(
      `/content-manager/collection-types/api::dog.dog/${data.dogs[0].documentId}`,
      {
        body: {
          ...partialDog,
          categories: [data.categories[0].id],
        },
        query: {
          locale: 'fr',
        },
      }
    );
    expect(res.status).toBe(200);
  });

  afterAll(stopAllServers);

  describe('Test content-types', () => {
    describe('getNonLocalizedAttributes', () => {
      test('Get non localized attributes (including compo and dz)', async () => {
        const res = await rq.post('/i18n/content-manager/actions/get-non-localized-fields', {
          body: {
            id: data.dogs[0].id,
            locale: data.dogs[0].locale,
            model: 'api::dog.dog',
          },
        });

        expect(res.body).toMatchObject({
          nonLocalizedFields: {
            description: 'A good girl',
            myCompo: { name: 'my compo', test: null },
            myDz: [
              {
                __component: 'default.simple',
                name: 'my compo',
                test: null,
              },
            ],
          },
          localizations: [
            { id: 2, locale: 'fr' },
            { id: 1, locale: 'en' },
          ],
        });
      });
    });
  });
});
