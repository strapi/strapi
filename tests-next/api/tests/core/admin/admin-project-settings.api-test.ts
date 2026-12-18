import fs from 'node:fs';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const LOGO = path.join(__dirname, 'fixtures/logo.png');

const fixtureFile = (name: string, type: string, filename = name) =>
  new File([fs.readFileSync(path.join(__dirname, 'fixtures', name))], filename, { type });

const logoForm = (field: string, file: File) => {
  const formData = new FormData();
  formData.append(field, file);

  return formData;
};

describe('Project settings', () => {
  let ctx: TestApp;
  let rq: Client;

  const getConfig = async (configPath: string) =>
    (
      await runInServer<{ value?: unknown }>(ctx.server, 'admin-project-settings', 'getConfig', {
        path: configPath,
      })
    ).value;
  const setConfig = (configPath: string, value: unknown) =>
    runInServer(ctx.server, 'admin-project-settings', 'setConfig', { path: configPath, value });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-project-settings',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-project-settings.js'));
      },
    });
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

    test('Upload a new JPEG logo', async () => {
      const res = await rq.post('/admin/project-settings', {
        formData: logoForm('menuLogo', fixtureFile('logo.jpg', 'image/jpeg')),
      });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        menuLogo: { ext: '.jpg', name: 'logo.jpg', width: 256, height: 256 },
      });
    });

    describe('with an upload type policy', () => {
      let originalUploadConfig: unknown;

      beforeEach(async () => {
        originalUploadConfig = await getConfig('plugin::upload.security');
      });

      afterEach(async () => {
        await setConfig('plugin::upload.security', originalUploadConfig);
      });

      test('Rejects a logo whose type is denied', async () => {
        await setConfig('plugin::upload.security', {
          allowedTypes: ['image/*'],
          deniedTypes: ['image/svg+xml'],
        });

        const before = await rq.get('/admin/project-settings');

        const res = await rq.post('/admin/project-settings', {
          formData: logoForm('menuLogo', fixtureFile('logo.svg', 'image/svg+xml')),
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatchObject({
          name: 'ValidationError',
          message: "File type 'image/svg+xml' is not allowed",
          details: {
            errors: [expect.objectContaining({ path: ['menuLogo'], name: 'ValidationError' })],
          },
        });

        const after = await rq.get('/admin/project-settings');
        expect(after.body.menuLogo).toEqual(before.body.menuLogo);
      });

      test('Rejects a logo whose type is not in the allow list', async () => {
        await setConfig('plugin::upload.security', { allowedTypes: ['image/jpeg'] });

        const res = await rq.post('/admin/project-settings', {
          formData: logoForm('authLogo', fixtureFile('logo.png', 'image/png')),
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatchObject({
          name: 'ValidationError',
          details: {
            errors: [expect.objectContaining({ path: ['authLogo'] })],
          },
        });
      });

      test('Rejects a logo whose file extension type is not in the allow list', async () => {
        await setConfig('plugin::upload.security', { allowedTypes: ['image/*'] });

        const res = await rq.post('/admin/project-settings', {
          formData: logoForm('menuLogo', fixtureFile('logo.svg', 'image/svg+xml', 'logo.js')),
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatchObject({
          name: 'ValidationError',
          details: {
            errors: [expect.objectContaining({ path: ['menuLogo'] })],
          },
        });
      });

      test('Accepts a logo whose type is allowed', async () => {
        await setConfig('plugin::upload.security', {
          allowedTypes: ['image/*'],
          deniedTypes: ['image/svg+xml'],
        });

        const res = await rq.post('/admin/project-settings', {
          formData: logoForm('authLogo', fixtureFile('logo.png', 'image/png')),
        });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ authLogo: { ext: '.png', name: 'logo.png' } });
      });

      test('Accepts an SVG logo when the policy allows it', async () => {
        await setConfig('plugin::upload.security', { allowedTypes: ['image/*'] });

        const res = await rq.post('/admin/project-settings', {
          formData: logoForm('menuLogo', fixtureFile('logo.svg', 'image/svg+xml')),
        });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ menuLogo: { ext: '.svg', name: 'logo.svg' } });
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
