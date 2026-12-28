import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type Client, type TestApp } from '../../../helpers';

describe('i18n - Content API /locales response schema', () => {
  let ctx: TestApp;
  let contentApiRq: Client;

  // What the route's declared response schema says about a real response, in the server
  const parseLocalesResponse = (body: unknown) =>
    runInServer<{ success: boolean; issues?: unknown[] }>(
      ctx.server,
      'locales-response-schema',
      'parseLocalesResponse',
      { body }
    );

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-locales-response-schema',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/locales-response-schema.js'));
      },
      seed: {
        locales: [{ code: 'en-US', name: 'English (United States) (en-US)' }],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });

    contentApiRq = createContentAPIClient(ctx.server, {
      token: ctx.seeded.apiTokens[0].accessKey,
    });
  });

  afterAll(stopAllServers);

  test('Real response with a region locale code and cuid2 documentIds matches the declared schema', async () => {
    const res = await contentApiRq.get('/i18n/locales');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'en-US', isDefault: false })])
    );

    const result = await parseLocalesResponse(res.body);

    expect(result.issues).toBeUndefined();
    expect(result.success).toBe(true);
  });
});
