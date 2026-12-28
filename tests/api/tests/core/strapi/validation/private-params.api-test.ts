// Test an API with all the possible filed types and simple filterings (no deep filtering, no relations)
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../../helpers';
import { createFixtures, scaffoldFixtures, type Fixture } from '../utils/fixtures';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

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
      target: 'api::card.card',
    },
    collector_friends: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::collector.collector',
    },
  },
};

const cardUid: UID.ContentType = 'api::card.card';
const collectorUid: UID.ContentType = 'api::collector.collector';

const fixtures = {
  card: [
    {
      name: 'Hugo LLORIS',
    },
    {
      name: 'Samuel UMTITI',
    },
    {
      name: 'Lucas HERNANDEZ',
    },
  ],
  collector: ({ card }: Record<string, Fixture[]>) => [
    {
      name: 'Bernard',
      age: 25,
      cards: [card[0].id, card[1].id],
    },
    (self: Fixture[]) => ({
      name: 'Isabelle',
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

describe('Validation - private params', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'validation-private-params',
      scaffold(app) {
        scaffoldFixtures(app);
        scaffoldContentType(app, card);
        scaffoldContentType(app, collector);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    const cards = await createFixtures(ctx.server, cardUid, fixtures.card);
    await createFixtures(ctx.server, collectorUid, fixtures.collector({ card: cards }));

    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
  });

  afterAll(stopAllServers);

  test('Error when filters has createdBy user email', async () => {
    const res = await rq({
      method: 'GET',
      url: '/collectors',
      qs: {
        filters: {
          createdBy: {
            email: {
              $eq: 'SomeRandomText',
            },
          },
        },
      },
    });

    expect(res.statusCode).toBe(400);
  });
});
