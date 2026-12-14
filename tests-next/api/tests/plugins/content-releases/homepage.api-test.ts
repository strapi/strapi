import path from 'node:path';

import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const productUID = 'api::product.product';

let ctx: TestApp;
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'releases-homepage',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'product',
        pluralName: 'products',
        displayName: 'Product',
        draftAndPublish: true,
        attributes: {
          name: { type: 'string', required: true },
          description: { type: 'string' },
        },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/frozen-clock.js'));
    },
  });
});

afterAll(async () => {
  await stopAllServers();
});

describeIfFeature('cms-content-releases', getServer, 'Content Releases API', () => {
  let rq: Client;

  const createRelease = async (name: string, params: Record<string, unknown> = {}) => {
    return rq.post('/content-releases/', {
      body: {
        name,
        scheduledAt: null,
        ...params,
      },
    });
  };

  const createReleaseAction = async (
    releaseId: number,
    {
      contentType,
      entryDocumentId,
      type,
    }: { contentType: string; entryDocumentId: string; type: string }
  ) => {
    return rq.post(`/content-releases/${releaseId}/actions`, {
      body: {
        entryDocumentId,
        contentType,
        type,
      },
    });
  };

  beforeAll(async () => {
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);

    // Freeze Date in the server for scheduledAt checks (server/frozen-clock.js). Timers stay
    // real, so the database pool and the release cron keep working.
    await runInServer(ctx.server, 'frozen-clock', 'setSystemTime', {
      now: new Date('2024-01-01T00:00:00.000Z').getTime(),
    });
  });

  afterAll(async () => {
    await runInServer(ctx.server, 'frozen-clock', 'useRealTime');
  });

  test('should retrieve the list of upcoming releases', async () => {
    // Create a release not scheduled
    const createNotScheduledReleaseRes = await createRelease('Not scheduled release');
    const notScheduledRelease = createNotScheduledReleaseRes.body.data;
    // Add a product to the release
    const product = await rq.post(`/content-manager/collection-types/${productUID}`, {
      body: {
        name: 'Product 1',
        description: 'Description',
      },
    });
    await createReleaseAction(notScheduledRelease.id, {
      contentType: productUID,
      entryDocumentId: product.body.data.documentId,
      type: 'publish',
    });

    // Create a release with scheduled date in the future
    await createRelease('Next week release', {
      scheduledAt: new Date('2024-01-08T00:00:00.000Z'),
      timezone: 'Europe/Madrid',
    });

    const response = await rq.get('/content-releases/homepage/upcoming-releases');

    // Assert the response
    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(2);
    // Scheduled releases come first (soonest first), undated ones fill the remaining slots
    expect(response.body.data[0].name).toBe('Next week release');
    expect(response.body.data[0].scheduledAt).toBeDefined();
    expect(response.body.data[0].timezone).toBe('Europe/Madrid');
    expect(response.body.data[0].status).toBe('empty');
    expect(response.body.data[1].name).toBe('Not scheduled release');
    expect(response.body.data[1].scheduledAt).toBeNull();
    expect(response.body.data[1].status).toBe('ready');
  });

  // A license without `maximumReleases` allows 3 pending releases: this stays within it (the
  // previous test left 2). Filling all 4 slots is covered by the service's unit tests.
  test('lists scheduled releases by date, whatever order they were created in, then undated ones', async () => {
    const created = await createRelease('Soonest release', {
      scheduledAt: new Date('2024-01-03T00:00:00.000Z'),
      timezone: 'Europe/Madrid',
    });
    expect(created.status).toBe(201);

    const res = await rq.get('/content-releases/homepage/upcoming-releases');

    expect(res.status).toBe(200);
    expect(res.body.data.map((release: { name: string }) => release.name)).toEqual([
      'Soonest release',
      'Next week release',
      'Not scheduled release',
    ]);
  });
});
