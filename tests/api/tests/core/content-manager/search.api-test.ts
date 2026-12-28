// Test an API with all the possible filed types and simple filterings (no deep filtering, no relations)
import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const CREATOR_FIELDS = ['updatedBy', 'createdBy'];

let ctx: TestApp;
let rq: Rq;
const data: { beds: Array<Record<string, unknown>> } = {
  beds: [],
};

const BED_UID: UID.ContentType = 'api::bed.bed';

// lodash's `omit`, for the plain objects of this file
const omit = (value: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

const bedModel: ContentTypeDefinition = {
  displayName: 'Bed',
  singularName: 'bed',
  pluralName: 'beds',
  kind: 'collectionType',
  draftAndPublish: true,
  options: {
    noStageAttribute: true,
  },
  attributes: {
    name: {
      type: 'string',
    },
    weight: {
      type: 'decimal',
    },
    shortDescription: {
      type: 'text',
    },
    description: {
      type: 'richtext',
    },
    sku: {
      type: 'uid',
    },
    savEmail: {
      type: 'email',
    },
    type: {
      enum: ['spring', 'foam', 'feather'],
      type: 'enumeration',
    },
    serialNumber: {
      type: 'biginteger',
    },
    peopleNumber: {
      type: 'integer',
    },
    fabricThickness: {
      type: 'float',
    },
  },
};

const bedFixtures: Array<Record<string, unknown>> = [
  {
    documentId: 'fixture-a',
    name: 'Sleepy Bed',
    weight: 12.4,
    shortDescription: 'Is a good bed to sleep in.',
    description: '**Is a very good bed to sleep in.** We promise.',
    sku: 'sleepybed_0152',
    savEmail: 'sav@bed.fr',
    type: 'foam',
    serialNumber: '9999999999999999',
    peopleNumber: 6,
    fabricThickness: 1.14157,
    publishedAt: null,
  },
  {
    documentId: 'fixture-b',
    name: 'Tired Bed',
    weight: 11.1,
    shortDescription: 'You will never wake up again.',
    description: '**You will never wake up again.** Never.',
    sku: 'tiredbed_0001',
    savEmail: 'sav@sleep.fr',
    type: 'feather',
    serialNumber: 1111111111111111,
    peopleNumber: 1,
    fabricThickness: 1.0001,
    publishedAt: null,
  },
  {
    documentId: 'fixture-c',
    name: 'Zombie Bed',
    weight: null,
    shortDescription: null,
    description: null,
    sku: null,
    savEmail: null,
    type: null,
    serialNumber: null,
    peopleNumber: null,
    fabricThickness: null,
    publishedAt: null,
  },
  {
    documentId: 'fixture-d',
    name: 'a*b_c%d\\e+f',
    weight: null,
    shortDescription: null,
    description: null,
    sku: null,
    savEmail: null,
    type: null,
    serialNumber: null,
    peopleNumber: null,
    fabricThickness: null,
    publishedAt: null,
  },
  {
    documentId: 'fixture-e',
    name: 'Tired Bed',
    weight: null,
    shortDescription: null,
    description: null,
    sku: null,
    savEmail: null,
    type: null,
    serialNumber: null,
    peopleNumber: 7,
    fabricThickness: null,
    publishedAt: null,
  },
];

describe('Search query', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-search',
      scaffold(app) {
        scaffoldContentType(app, bedModel);
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    // Rows of the database layer, as the content API output sanitizer returned them to the legacy
    // builder: without `locale`, a private attribute of a non-localized content type
    for (const bed of bedFixtures) {
      data.beds.push(omit(await queryDb(ctx.server, BED_UID, 'create', { data: bed }), ['locale']));
    }
  });

  afterAll(stopAllServers);

  describe('Without filters', () => {
    test('search for "documentId"', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-manager/collection-types/api::bed.bed',
        qs: {
          _q: data.beds[2].documentId,
        },
      });

      expect(Array.isArray(res.body.results)).toBe(true);
      expect(res.body.results.length).toBe(1);
      expect(res.body.results[0]).toMatchObject(data.beds[2]);
    });

    test.each(Object.keys(omit(bedFixtures[0], ['publishedAt', 'documentId'])))(
      'search that target column %j',
      async (columnName) => {
        const res = await rq({
          method: 'GET',
          url: '/content-manager/collection-types/api::bed.bed',
          qs: {
            _q: bedFixtures[0][columnName],
          },
        });

        expect(Array.isArray(res.body.results)).toBe(true);
        expect(res.body.results.length).toBe(1);
        expect(res.body.results[0]).toMatchObject(data.beds[0]);
      }
    );

    test('search with an empty query', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-manager/collection-types/api::bed.bed',
        qs: {
          _q: '',
        },
      });

      expect(Array.isArray(res.body.results)).toBe(true);
      expect(res.body.results.length).toBe(data.beds.length);
      expect(
        res.body.results.map((value: Record<string, unknown>) =>
          omit(value, [...CREATOR_FIELDS, 'locale', 'localizations', 'status'])
        )
      ).toEqual(expect.arrayContaining(data.beds));
    });

    test('search with special characters', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-manager/collection-types/api::bed.bed',
        qs: {
          _q: data.beds[3].name,
        },
      });

      expect(Array.isArray(res.body.results)).toBe(true);
      expect(res.body.results.length).toBe(1);
      expect(res.body.results[0]).toMatchObject(data.beds[3]);
    });
  });

  describe('With filters', () => {
    test('search with an empty query & peopleNumber > 0', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-manager/collection-types/api::bed.bed',
        qs: {
          _q: '',
          filters: {
            peopleNumber: { $gt: 0 },
          },
        },
      });

      expect(Array.isArray(res.body.results)).toBe(true);
      expect(res.body.results.length).toBe(3);
      expect(res.body.results).toMatchObject([data.beds[0], data.beds[1], data.beds[4]]);
    });
    test('search with an empty query & peopleNumber > 1', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-manager/collection-types/api::bed.bed',
        qs: {
          _q: '',
          filters: {
            peopleNumber: { $gt: 1 },
          },
        },
      });

      expect(Array.isArray(res.body.results)).toBe(true);
      expect(res.body.results.length).toBe(2);
      expect(res.body.results).toMatchObject([data.beds[0], data.beds[4]]);
    });

    test('search with an empty query & peopleNumber in [1, 6]', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-manager/collection-types/api::bed.bed',
        qs: {
          filters: {
            peopleNumber: [1, 6],
          },
          _q: '',
        },
      });

      expect(Array.isArray(res.body.results)).toBe(true);
      expect(res.body.results.length).toBe(2);
      expect(res.body.results).toMatchObject(data.beds.slice(0, 2));
    });
    test('search for "Sleepy Bed" & peopleNumber < 7', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-manager/collection-types/api::bed.bed',
        qs: {
          _q: 'Sleepy Bed',
          filters: {
            peopleNumber: {
              $lt: 7,
            },
          },
        },
      });

      expect(Array.isArray(res.body.results)).toBe(true);
      expect(res.body.results.length).toBe(1);
      expect(res.body.results).toMatchObject([data.beds[0]]);
    });
  });
});
