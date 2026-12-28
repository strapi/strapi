import fs from 'node:fs';
import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type App,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type TestApp } from '../../../../helpers';
import { createFixtures, scaffoldFixtures, type Fixture } from '../../utils/fixtures';
import { asRq, type Rq } from '../../utils/rq';

// Default qs arrayLimit in strapi::query is 100; more indexed keys yield a non-array populate value.
const INDEXED_POPULATE_COUNT = 105;

const LEAF_UID: UID.ContentType = 'api::pop-array-limit-leaf.pop-array-limit-leaf';
const HUB_UID: UID.ContentType = 'api::pop-array-limit-hub.pop-array-limit-hub';

const leafContentType: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Populate array limit leaf',
  singularName: 'pop-array-limit-leaf',
  pluralName: 'pop-array-limit-leaves',
  attributes: {
    name: { type: 'string' },
  },
};

const hubAttributes: ContentTypeDefinition['attributes'] = {};
for (let i = 0; i < INDEXED_POPULATE_COUNT; i += 1) {
  hubAttributes[`r${i}`] = {
    type: 'relation',
    relation: 'oneToOne',
    target: 'api::pop-array-limit-leaf.pop-array-limit-leaf',
  };
}

const hubContentType: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Populate array limit hub',
  singularName: 'pop-array-limit-hub',
  pluralName: 'pop-array-limit-hubs',
  attributes: {
    title: { type: 'string' },
    ...hubAttributes,
  },
};

function buildIndexedPopulateQuery(count: number) {
  const parts = [];
  for (let i = 0; i < count; i += 1) {
    parts.push(`populate[${i}]=${encodeURIComponent(`r${i}`)}`);
  }
  return parts.join('&');
}

const QUERY_MIDDLEWARE = "'strapi::query'";

let generatedMiddlewares: string;

const middlewaresFile = (app: App) => path.join(app.dir, 'config', 'middlewares.js');

/** The app's middlewares config, read at boot, with `arrayLimit` set on `strapi::query`. */
function setQueryArrayLimit(app: App, arrayLimit: number) {
  generatedMiddlewares = fs.readFileSync(middlewaresFile(app), 'utf8');
  if (!generatedMiddlewares.includes(QUERY_MIDDLEWARE)) {
    throw new Error(`No ${QUERY_MIDDLEWARE} in ${middlewaresFile(app)}.`);
  }
  fs.writeFileSync(
    middlewaresFile(app),
    generatedMiddlewares.replace(
      QUERY_MIDDLEWARE,
      JSON.stringify({ name: 'strapi::query', config: { arrayLimit } })
    )
  );
}

const LEAF_NAME = 'populated-leaf';

let ctx: TestApp;
let rq: Rq;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-populate-query-array-limit-populate',
    scaffold(app) {
      scaffoldFixtures(app);
      scaffoldContentType(app, leafContentType);
      scaffoldContentType(app, hubContentType);
      setQueryArrayLimit(app, INDEXED_POPULATE_COUNT + 50);
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  const leaves = await createFixtures(ctx.server, LEAF_UID, [{ name: LEAF_NAME }]);
  await createFixtures(ctx.server, HUB_UID, [{ title: 'hub-row', r0: leaves[0].id }]);

  rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
});

afterAll(stopAllServers);

describe('Content API | populate (qs arrayLimit)', () => {
  describe('strapi::query with higher arrayLimit', () => {
    test('returns populated relations when the request has more than 100 indexed populate keys', async () => {
      const res = await rq({
        method: 'GET',
        url: `/pop-array-limit-hubs?${buildIndexedPopulateQuery(INDEXED_POPULATE_COUNT)}`,
      });

      expect(res.statusCode).toBe(200);
      const hub = res.body.data.find((row: Fixture) => row.title === 'hub-row');
      expect(hub).toBeDefined();
      expect(hub.r0).toEqual(expect.objectContaining({ name: LEAF_NAME }));
      expect(hub.r1).toBeNull();
    });
  });

  describe('default strapi::query', () => {
    beforeAll(async () => {
      await ctx.server.restart({
        beforeStart() {
          fs.writeFileSync(middlewaresFile(ctx.app), generatedMiddlewares);
        },
      });
    });

    test('returns 400 with a clear arrayLimit error when the request has more than 100 indexed populate keys', async () => {
      const res = await rq({
        method: 'GET',
        url: `/pop-array-limit-hubs?${buildIndexedPopulateQuery(INDEXED_POPULATE_COUNT)}`,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: expect.stringContaining(`Too many populate entries (${INDEXED_POPULATE_COUNT})`),
      });
      expect(res.body.error.message).not.toMatch(/Invalid key 2/);
    });
  });
});
