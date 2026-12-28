// Test an API with all the possible filed types and simple filtering (no deep filtering, no relations)
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../helpers';
import { createFixtures, sanitizeFixtures, scaffoldFixtures, type Fixture } from './utils/fixtures';
import { asRq, type Rq } from './utils/rq';

const BED_UID: UID.ContentType = 'api::bed.bed';

let ctx: TestApp;
let rq: Rq;
const data: { bed: Fixture[] } = {
  bed: [],
};

const bedModel: ContentTypeDefinition = {
  displayName: 'Bed',
  singularName: 'bed',
  pluralName: 'beds',
  kind: 'collectionType',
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

const bedFixtures: Fixture[] = [
  {
    documentId: 'fixture-a',
    name: 'Sleepy Bed',
    weight: 12.4,
    shortDescription: 'Is a good bed to sleep in.',
    description: '**Is a very good bed to sleep in.** We promise.',
    sku: 'sleepybed_0152',
    savEmail: 'sav@bed.fr',
    type: 'foam',
    serialNumber: 999999999999999,
    peopleNumber: 6,
    fabricThickness: 1.14157,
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
  },
  {
    documentId: 'fixture-3',
    // other beds don't contain any 3 in order to find only Zombie Bed when searching 3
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
  },
];

describe('Search query', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'search',
      scaffold(app) {
        scaffoldFixtures(app);
        scaffoldContentType(app, bedModel);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    const beds = await createFixtures(ctx.server, BED_UID, bedFixtures);
    data.bed = await sanitizeFixtures(ctx.server, BED_UID, beds);
  });

  afterAll(stopAllServers);

  describe('Without filters', () => {
    test('search for "documentId"', async () => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: data.bed[2].documentId,
        },
      });

      expect(res.body.data.length).toBe(1);

      expect(res.body.data[0]).toMatchObject(data.bed[2]);
    });

    test.each(Object.keys(bedFixtures[0]))('search that target column %j', async (columnName) => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: bedFixtures[0][columnName],
        },
      });

      expect(res.body.data.length).toBe(1);

      expect(res.body.data[0]).toMatchObject(data.bed[0]);
    });

    test('search with an empty query', async () => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: '',
        },
      });

      expect(res.body.data.length).toBe(5);
      expect(res.body.data).toEqual(expect.arrayContaining(data.bed));
      expect(res.body.meta).toMatchObject({
        pagination: {
          page: 1,
          pageSize: 25,
          pageCount: 1,
          total: 5,
        },
      });
    });

    test('search with special characters', async () => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: data.bed[3].name,
        },
      });

      expect(res.body.data.length).toBe(1);

      expect(res.body.data[0]).toMatchObject(data.bed[3]);
    });
  });

  describe('With filters', () => {
    test('search with an empty query & peopleNumber > 0', async () => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: '',
          filters: {
            peopleNumber: { $gt: 0 },
          },
        },
      });

      expect(res.body.data.length).toBe(3);

      const expected = [data.bed[0], data.bed[1], data.bed[4]];

      expect(res.body.data).toEqual(expect.arrayContaining(expected));

      expect(res.body.meta).toMatchObject({
        pagination: {
          page: 1,
          pageSize: 25,
          pageCount: 1,
          total: 3,
        },
      });
    });

    test('search with an empty query & peopleNumber > 1', async () => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: '',
          filters: {
            peopleNumber: { $gt: 1 },
          },
        },
      });

      expect(res.body.data.length).toBe(2);

      const expected = [data.bed[0], data.bed[4]];
      expect(res.body.data).toEqual(expect.arrayContaining(expected));
    });

    test('search with an empty query & peopleNumber in [1, 6]', async () => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: '',
          filters: {
            peopleNumber: [1, 6],
          },
        },
      });

      expect(res.body.data.length).toBe(2);

      const expected = data.bed.slice(0, 2);
      expect(res.body.data).toEqual(expect.arrayContaining(expected));
    });

    test('search for "Sleepy Bed" & peopleNumber < 7', async () => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: 'Sleepy Bed',
          filters: {
            peopleNumber: {
              $lt: 7,
            },
          },
        },
      });

      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0]).toMatchObject(data.bed[0]);
    });

    test('search with a backslash', async () => {
      const res = await rq({
        method: 'GET',
        url: '/beds',
        qs: {
          _q: 'Sleepy Bed',
          filters: {
            name: {
              $contains: 'test\\',
            },
          },
        },
      });

      expect(res.body.data.length).toBe(0);
    });
  });
});
