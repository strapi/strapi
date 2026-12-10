import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

let ctx: TestApp;
let rq: Rq;

const getConfig = (configPath: string) =>
  runInServer(ctx.server, 'image-dimension', 'getConfig', { path: configPath });
const setConfig = (configPath: string, value: unknown) =>
  runInServer(ctx.server, 'image-dimension', 'setConfig', { path: configPath, value });

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-image-dimension',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/image-dimension.js'));
    },
  });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
});

afterAll(stopAllServers);

describe('Dimensions are populated when uploading an image', () => {
  test.each([['.jpg'], ['.png'], ['.webp'], ['.tiff'], ['.gif']])(
    'Dimensions are populated for %s',
    async (ext) => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: { files: fixture(`strapi${ext}`) },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body[0]).toMatchObject({
        width: 256,
        height: 256,
        ext,
      });
    }
  );

  test('SVG uploads are rejected by the default security policy', async () => {
    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData: { files: fixture('strapi.svg') },
    });

    expect(res.statusCode).toBe(400);
  });

  test('Dimensions are populated for SVG when explicitly allowed', async () => {
    const originalSecurityConfig = await getConfig('plugin::upload.security');

    try {
      await setConfig('plugin::upload.security', { allowedTypes: ['image/*'] });
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: { files: fixture('strapi.svg') },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body[0]).toMatchObject({
        width: 256,
        height: 256,
        ext: '.svg',
      });
    } finally {
      await setConfig('plugin::upload.security', originalSecurityConfig);
    }
  });
});
