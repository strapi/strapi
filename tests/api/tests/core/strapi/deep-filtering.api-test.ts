// Test an API with all the possible filed types and simple filterings (no deep filtering, no relations)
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

const CARD_UID: UID.ContentType = 'api::card.card';
const COLLECTOR_UID: UID.ContentType = 'api::collector.collector';

const data: { card: Fixture[]; collector: Fixture[] } = {
  card: [],
  collector: [],
};
let rq: Rq;
let ctx: TestApp;

const card: ContentTypeDefinition = {
  displayName: 'Card',
  singularName: 'card',
  pluralName: 'cards',
  kind: 'collectionType',
  attributes: {
    name: {
      type: 'string',
    },
  },
};

const collector: ContentTypeDefinition = {
  displayName: 'Collector',
  singularName: 'collector',
  pluralName: 'collectors',
  kind: 'collectionType',
  attributes: {
    name: {
      type: 'string',
    },
    age: {
      type: 'integer',
    },
    cards: {
      type: 'relation',
      relation: 'oneToMany',
      target: CARD_UID,
    },
    collector_friends: {
      type: 'relation',
      relation: 'oneToMany',
      target: COLLECTOR_UID,
    },
  },
};

const fixtures = {
  card: [{ name: 'Hugo LLORIS' }, { name: 'Samuel UMTITI' }, { name: 'Lucas HERNANDEZ' }],
  collector: ({ card }: { card: Fixture[] }) => [
    {
      name: 'Bernard',
      age: 25,
      cards: [card[0].id, card[1].id],
    },
    (self: Fixture[]) => ({
      // Contains a space so a `_q` on the full name can never match a cuid2 documentId.
      name: 'Isabelle Martin',
      age: 55,
      cards: [card[0].id],
      collector_friends: [self[0].id],
    }),
    (self: Fixture[]) => ({
      name: 'Kenza',
      age: 25,
      cards: [],
      collector_friends: [self[0].id],
    }),
  ],
};

const pagination = {
  page: 1,
  pageSize: 25,
  pageCount: 1,
};

describe('Deep Filtering API', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'deep-filtering',
      scaffold(app) {
        scaffoldFixtures(app);
        scaffoldContentType(app, card);
        scaffoldContentType(app, collector);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    const cards = await createFixtures(ctx.server, CARD_UID, fixtures.card);
    const collectors = await createFixtures(
      ctx.server,
      COLLECTOR_UID,
      fixtures.collector({ card: cards })
    );

    data.card = await sanitizeFixtures(ctx.server, CARD_UID, cards);
    data.collector = await sanitizeFixtures(ctx.server, COLLECTOR_UID, collectors);
  });

  afterAll(stopAllServers);

  describe('Without search', () => {
    describe('Filter on a manyWay relation', () => {
      test('Should return 2 results', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: { cards: { name: data.card[0].name } },
          },
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 2,
        });
        expect(res.body.data.length).toBe(2);
        expect(res.body.data[0]).toMatchObject(data.collector[0]);
        expect(res.body.data[1]).toMatchObject(data.collector[1]);
      });

      test('Should return 1 result', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: { cards: { name: data.card[1].name } },
          },
        });

        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 1,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(1);
        expect(res.body.data[0]).toMatchObject(data.collector[0]);
      });

      test('should return 2 results when deep filtering with nested $or', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: {
              cards: {
                $or: [
                  {
                    name: data.card[0].name,
                  },
                  {
                    name: data.card[1].name,
                  },
                ],
              },
            },
          },
        });

        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 2,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(2);
        expect(res.body.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining(data.collector[0]),
            expect.objectContaining(data.collector[1]),
          ])
        );
      });

      test('should return 2 results when deep filtering with $or', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: {
              $or: [
                {
                  cards: {
                    name: data.card[0].name,
                  },
                },
                {
                  cards: {
                    name: data.card[1].name,
                  },
                },
              ],
            },
          },
        });

        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 2,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(2);
        expect(res.body.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining(data.collector[0]),
            expect.objectContaining(data.collector[1]),
          ])
        );
      });

      test('should return a result when deep filtering with nested $and', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: {
              cards: {
                $and: [
                  {
                    name: {
                      $containsi: 'HUGO',
                    },
                  },
                  {
                    name: {
                      $containsi: 'LLORIS',
                    },
                  },
                ],
              },
            },
          },
        });

        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 2,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(2);
        expect(res.body.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining(data.collector[0]),
            expect.objectContaining(data.collector[1]),
          ])
        );
      });

      test('should return no result when deep filtering with nested $and', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: {
              cards: {
                $and: [
                  {
                    name: {
                      $contains: 'HUGO',
                    },
                  },
                  {
                    name: {
                      $contains: 'UMTITI',
                    },
                  },
                ],
              },
            },
          },
        });

        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          pageCount: 0,
          total: 0,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(0);
      });
    });

    describe('Filter on a self manyWay relation', () => {
      test('Should return 2 results', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: { collector_friends: { name: data.collector[0].name } },
          },
        });
        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 2,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(2);
        expect(res.body.data).toEqual(expect.arrayContaining(data.collector.slice(1, 3)));
      });
    });
  });

  describe('With search', () => {
    describe('Filter on a manyWay relation', () => {
      test('cards.name + empty search', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: {
              cards: {
                name: data.card[0].name,
              },
            },
            _q: '',
          },
        });
        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 2,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(2);
        expect(res.body.data).toEqual(expect.arrayContaining(data.collector.slice(0, 2)));
      });

      // Searching by short strings could randomnly match with the document id
      test('cards.name + _q=Bernard', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: {
              cards: {
                name: data.card[0].name,
              },
            },
            _q: 'Bernard',
          },
        });

        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 1,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(1);
        expect(res.body.data[0]).toMatchObject(data.collector[0]);
      });
    });

    describe('Filter on a self manyWay relation', () => {
      test('collector_friends.name + empty search', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: {
              collector_friends: {
                name: data.collector[0].name,
              },
            },
            _q: '',
          },
        });

        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 2,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(2);
        expect(res.body.data).toEqual(expect.arrayContaining(data.collector.slice(1, 3)));
      });

      test('collector_friends.name + search full name', async () => {
        const res = await rq({
          method: 'GET',
          url: '/collectors',
          qs: {
            filters: {
              collector_friends: {
                name: data.collector[0].name,
              },
            },
            // `_q` also searches `documentId`, a random cuid2 over [a-z0-9], so any term
            // without a space can occur inside another row's documentId by chance and add
            // a row. Search the full name, which contains a space, so that cannot happen.
            _q: data.collector[1].name,
          },
        });

        expect(res.body.meta.pagination).toMatchObject({
          ...pagination,
          total: 1,
        });
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(1);
        expect(res.body.data[0]).toMatchObject(data.collector[1]);
      });
    });
  });
});
