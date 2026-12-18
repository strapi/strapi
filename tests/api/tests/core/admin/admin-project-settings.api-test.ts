import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const LOGO = path.join(__dirname, 'fixtures/logo.png');

describe('Project settings', () => {
  let ctx: TestApp;
  let rq: Client;

  beforeAll(async () => {
    ctx = await setupApp({ name: 'admin-project-settings' });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  describe('Menu Logo', () => {
    test('Upload a new logo', async () => {
      const formData = new FormData();
      formData.append(
        'menuLogo',
        new Blob([fs.readFileSync(LOGO)], { type: 'image/png' }),
        'logo.png'
      );
      const res = await rq.post('/admin/project-settings', { formData });

      expect(res.status).toBe(200);

      const getRes = await rq.get('/admin/project-settings');

      expect(getRes.body).toMatchObject({
        menuLogo: {
          ext: '.png',
          height: 35,
          name: 'logo.png',
          size: 1.06,
          url: expect.anything(),
          width: 35,
        },
      });
    });

    test('Reset to Strapi logo', async () => {
      const formData = new FormData();
      formData.append('menuLogo', 'null');
      const postRes = await rq.post('/admin/project-settings', { formData });

      expect(postRes.status).toBe(200);

      const getRes = await rq.get('/admin/project-settings');

      expect(getRes.body).toMatchObject({
        menuLogo: null,
      });
    });
  });
});
