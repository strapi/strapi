import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const IMAGE = path.join(__dirname, '../upload/fixtures/rec.jpg');

let ctx: TestApp;
let rq: Client;

const uploadFile = async (client: Client) => {
  const formData = new FormData();
  formData.append(
    'files',
    new Blob([fs.readFileSync(IMAGE)], { type: 'image/jpeg' }),
    path.basename(IMAGE)
  );
  return client.post('/upload', { formData });
};

/**
 * Testing the Homepage API endpoints of the admin package.
 */
describe('Admin Homepage API', () => {
  beforeAll(async () => {
    ctx = await setupApp({ name: 'admin-homepage' });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  /**
   * GET /admin/homepage/key-statistics
   * - Used to display various project's statistics in a widget on the Homepage.
   */
  test('send key statistics about content across the cms', async () => {
    // Now call the key statistics endpoint
    const response = await rq.get('/admin/homepage/key-statistics');

    expect(response.status).toBe(200);
    // Default values
    const initialData = response.body.data;

    // Perform a few actions that will update the key statistics
    // Upload a file
    const uploadRes = await uploadFile(rq);
    expect(uploadRes.status).toBe(201);

    // Add a new API token
    const apiTokenRes = await rq.post('/admin/api-tokens', {
      body: {
        lifespan: null,
        description: '',
        type: 'full-access',
        name: 'Admin homepage - Full Access',
        permissions: null,
      },
    });
    expect(apiTokenRes.status).toBe(201);

    // Add a new locale
    const localeRes = await rq.post('/i18n/locales', {
      body: {
        code: 'es',
        name: 'Spanish',
        isDefault: true,
      },
    });
    expect(localeRes.status).toBe(200);

    // Add a new webhook
    const webhookRes = await rq.post('/admin/webhooks', {
      body: {
        events: [],
        headers: {},
        name: 'My test token',
        url: 'http://localhost/test-webhook',
      },
    });
    expect(webhookRes.status).toBe(201);

    const responseUpdated = await rq.get('/admin/homepage/key-statistics');

    expect(responseUpdated.status).toBe(200);
    const newData = {
      ...initialData,
      assets: initialData.assets + 1,
      locales: initialData.locales + 1,
      webhooks: initialData.webhooks + 1,
      apiTokens: initialData.apiTokens + 1,
    };
    // Updated values
    expect(responseUpdated.body.data).toMatchObject(newData);
  });
});
